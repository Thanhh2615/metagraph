import { randomBytes, randomUUID } from 'node:crypto';
import { MetaGraphError } from '../core/protocol/errors.js';
import { isRecord, readNumber, readString } from '../core/utils/guard.js';
import { generateTotp } from '../core/utils/totp.js';
import type { MobileHttpClient } from './client.js';
import { encryptMobilePasswordV1, encryptMobilePasswordV2 } from './password-crypto.js';
import { resolveMobileOperation, type MobileWireProfile } from './profile.js';
import { classifyMobileErrors, extractScreenActionString, extractTwoFactorContext, parseScreenResponse } from './screen-parser.js';
import type {
  MobileCredentials,
  MobileLoginResult,
  MobileOperationLookup,
  MobilePasswordKey,
  MobileSessionCookiesResult,
} from './types.js';

const MACHINE_ID_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const ACCEPT_JSON_XML = 'application/json, text/json, text/x-json, text/javascript, application/xml, text/xml';

interface AuthGuardRef { guard: () => boolean }
type TokenOutcome = { readonly ok: true; readonly accessToken: string } | { readonly ok: false; readonly error: string };

function generateMachineId(): string {
  let out = '';
  for (const byte of randomBytes(24)) out += MACHINE_ID_CHARS.charAt(byte % MACHINE_ID_CHARS.length);
  return out;
}

function appAccessToken(profile: MobileWireProfile): string {
  return `${profile.appId}|${profile.appSecret}`;
}

function loginFailure(error?: string): MobileLoginResult {
  return { success: false, accessToken: '', sessionCookies: '', ...(error !== undefined ? { error } : {}) };
}

function commitToken(client: MobileHttpClient, ref: AuthGuardRef, token: string): boolean {
  if (!ref.guard()) return false;
  client.setAccessToken(token);
  ref.guard = client.captureSessionGuard();
  return true;
}

function buildScreenContext(profile: MobileWireProfile, themeParams: readonly unknown[] = []): Record<string, unknown> {
  return {
    using_white_navbar: true, styles_id: profile.stylesId, pixel_ratio: 3, is_push_on: true,
    debug_tooling_metadata_token: null, is_flipper_enabled: false, theme_params: themeParams,
    [profile.screenVersionField]: profile.screenVersion,
  };
}

function buildScreenHeaders(profile: MobileWireProfile): Record<string, string> {
  const h = profile.headers;
  return { Authorization: `OAuth ${appAccessToken(profile)}`, [h.graphqlRequestPurpose]: 'fetch', [h.deviceGroup]: '3003', Accept: ACCEPT_JSON_XML };
}

function buildRestHeaders(profile: MobileWireProfile): Record<string, string> {
  return { Authorization: 'OAuth null', [profile.headers.friendlyName]: 'authenticate', [profile.headers.requestAnalyticsTags]: 'unknown' };
}

function isRestLoginFrame(frames: readonly Record<string, unknown>[]): Record<string, unknown> | undefined {
  const entry = frames.length === 1 ? frames[0] : undefined;
  if (entry === undefined || (entry['errors'] !== undefined && entry['errors'] !== null)) return undefined;
  const hasError = entry['error'] !== undefined && entry['error'] !== null;
  if (hasError && (Object.hasOwn(entry, 'access_token') || Object.hasOwn(entry, 'session_cookies'))) return undefined;
  return entry;
}

function formatSessionCookies(raw: unknown): string | undefined {
  if (!Array.isArray(raw)) return undefined;
  const pairs: string[] = [];
  for (const item of raw) {
    if (!isRecord(item)) return undefined;
    const name = readString(item, 'name');
    const value = readString(item, 'value');
    if (!name || value === undefined) return undefined;
    pairs.push(`${name}=${value}`);
  }
  return pairs.join('; ');
}

function extractRestMfa(frame: Record<string, unknown>): { readonly firstFactor: string; readonly uid: number } | undefined {
  const error = frame['error'];
  if (!isRecord(error) || readNumber(error, 'code') !== 406 || !isRecord(error['error_data'])) return undefined;
  const firstFactor = readString(error['error_data'], 'login_first_factor')?.trim();
  const uid = readNumber(error['error_data'], 'uid');
  return firstFactor && uid !== undefined && Number.isSafeInteger(uid) && uid > 0 ? { firstFactor, uid } : undefined;
}

function finalizeRestLogin(client: MobileHttpClient, frame: Record<string, unknown>, ref: AuthGuardRef): MobileLoginResult {
  const token = readString(frame, 'access_token')?.trim();
  const cookies = formatSessionCookies(frame['session_cookies']);
  if (!token || cookies === undefined) return loginFailure('Missing access_token or session_cookies');
  if (!commitToken(client, ref, token)) return loginFailure('Mobile session stopped');
  return { success: true, accessToken: token, sessionCookies: cookies };
}

function readNestedSessionInfo(frame: Record<string, unknown> | undefined): MobileSessionCookiesResult | null {
  if (frame === undefined || !isRecord(frame['data'])) return null;
  const ntAsync = frame['data']['native_templates_async'];
  if (!isRecord(ntAsync) || !Array.isArray(ntAsync['native_template_bundles'])) return null;
  const bundle = ntAsync['native_template_bundles'][0];
  if (!isRecord(bundle) || !Array.isArray(bundle['nt_bundle_attributes'])) return null;
  const attr = bundle['nt_bundle_attributes'][0];
  if (!isRecord(attr) || !isRecord(attr['profile_switcher_eligible_profile'])) return null;
  const info = attr['profile_switcher_eligible_profile']['session_info'];
  if (!isRecord(info)) return null;
  const accessToken = readString(info, 'access_token')?.trim();
  const sessionCookies = readString(info, 'session_cookies');
  return accessToken && sessionCookies !== undefined ? { accessToken, sessionCookies } : null;
}

function buildScreenParams(profile: MobileWireProfile, appId: string, inner: Record<string, unknown>, theme: readonly unknown[] = []): Record<string, unknown> {
  return {
    params: { params: JSON.stringify({ params: JSON.stringify(inner) }), [profile.screenVersioningField]: profile.screenVersion, app_id: appId },
    scale: '3',
    nt_context: buildScreenContext(profile, theme),
  };
}

/** Fetches the server RSA public key and `keyId` for encrypting mobile passwords. */
export async function fetchPasswordKey(client: MobileHttpClient, options?: { readonly deviceId?: string }): Promise<MobilePasswordKey> {
  const profile = client.getProfile();
  const fk = profile.formKeys;
  const params = new URLSearchParams({
    device_id: options?.deviceId ?? randomUUID(), version: '2', flow: 'CONTROLLER_INITIALIZATION',
    locale: client.getLocale(), client_country_code: client.getCountryCode(), method: 'GET',
    [fk.friendlyName]: 'pwdKeyFetch', [fk.callerClass]: profile.authCallerClass, access_token: appAccessToken(profile),
  });
  const frames = await client.graphqlCall({
    url: `${profile.origins.graph}${profile.paths.passwordKeyFetch}`,
    friendlyName: 'pwdKeyFetch', callerClass: profile.authCallerClass, rawBody: params.toString(),
    customHeaders: { Authorization: 'OAuth null', Accept: ACCEPT_JSON_XML },
  });
  const first = frames[0];
  const publicKey = first !== undefined ? readString(first, 'public_key')?.trim() : undefined;
  const keyId = first !== undefined ? readNumber(first, 'key_id') : undefined;
  if (!publicKey || keyId === undefined || !Number.isInteger(keyId) || keyId < 0 || keyId > 255) {
    throw new MetaGraphError({ category: 'parse', message: 'Invalid password encryption key response' });
  }
  return { publicKey, keyId };
}

/** Retrieves session cookies for `profileId` via `mobile.getSessionCookies`. */
export async function getSessionCookies(client: MobileHttpClient, profileId: string, registry?: MobileOperationLookup): Promise<MobileSessionCookiesResult | null> {
  const guard = client.captureSessionGuard();
  const trimmed = profileId.trim();
  if (!guard() || trimmed.length === 0) return null;
  const ntContext = buildScreenContext(client.getProfile());
  try {
    const frames = await client.graphqlCall({
      ...resolveMobileOperation('mobile.getSessionCookies', registry),
      analyticsTags: ['GraphServices'],
      variables: {
        scale: '3', nt_context: ntContext, profile_image_size: 280, include_image_ranges: true,
        params: { payload: `/profile/switcher/directswitch?profile_id=${encodeURIComponent(trimmed)}&caller_subsurface=bookmarks_nt_switcher&logging_event_session_id=${randomUUID()}`, nt_context: ntContext },
      },
    });
    if (!guard()) return null;
    const info = readNestedSessionInfo(frames[0]);
    if (info !== null) client.setAccessToken(info.accessToken);
    return info;
  } catch { return null; }
}

async function submitScreenTwoFactor(
  client: MobileHttpClient, secret: string, twoFactorContext: string, deviceId: string, familyDeviceId: string, ref: AuthGuardRef, registry?: MobileOperationLookup,
): Promise<TokenOutcome> {
  if (!ref.guard()) return { ok: false, error: 'Mobile session stopped' };
  let code: string;
  try { code = generateTotp(secret); } catch { return { ok: false, error: 'Failed to generate TOTP code' }; }
  const profile = client.getProfile();
  const inner = {
    client_input_params: { auth_secure_device_id: '', code, should_trust_device: 1, family_device_id: familyDeviceId, device_id: deviceId, cloud_trust_token: null, machine_id: '' },
    server_params: { device_id: deviceId, cloud_trust_token: null, challenge: 'totp', machine_id: '', two_step_verification_context: twoFactorContext, flow_source: 'two_factor_login', latency_instance_id: Date.now() },
  };
  const frames = await client.altGraphqlCall({
    ...resolveMobileOperation('mobile.verifyTwoFactor', registry),
    customHeaders: buildScreenHeaders(profile),
    variables: buildScreenParams(profile, profile.twoFactorScreenAppId, inner),
  });
  const first = frames[0];
  if (first === undefined || classifyMobileErrors(first) !== 'none') return { ok: false, error: 'Two-factor verification failed' };
  const parsed = parseScreenResponse(first, profile);
  if (!ref.guard() || !parsed.accessToken) return { ok: false, error: 'Missing access token after 2FA' };
  return { ok: true, accessToken: parsed.accessToken };
}

async function resolveScreenLoginToken(
  client: MobileHttpClient, frame: Record<string, unknown> | undefined, credentials: MobileCredentials, deviceId: string, familyDeviceId: string, ref: AuthGuardRef, registry?: MobileOperationLookup,
): Promise<TokenOutcome> {
  if (frame === undefined || classifyMobileErrors(frame) !== 'none') {
    return { ok: false, error: 'Screen login returned upstream error' };
  }
  const profile = client.getProfile();
  const actionRaw = extractScreenActionString(frame, profile) ?? '';
  if (actionRaw.includes('two_step_verification')) {
    const ctx = extractTwoFactorContext(frame, profile).context;
    if (!ctx) return { ok: false, error: 'Missing two-factor verification context' };
    if (!credentials.twoFactorSecret) return { ok: false, error: 'Missing twoFactorSecret' };
    return submitScreenTwoFactor(client, credentials.twoFactorSecret, ctx, deviceId, familyDeviceId, ref, registry);
  }
  if (actionRaw.includes('access_token')) {
    const token = parseScreenResponse(frame, profile).accessToken;
    if (token) return { ok: true, accessToken: token };
  }
  return { ok: false, error: 'Login did not produce a valid session token' };
}

/** Authenticates using the mobile screen-bundle GraphQL flow (`V1` password encryption + local TOTP 2FA). */
export async function loginScreenFlow(client: MobileHttpClient, credentials: MobileCredentials, registry?: MobileOperationLookup): Promise<MobileLoginResult> {
  const ref: AuthGuardRef = { guard: client.captureSessionGuard() };
  const uid = credentials.uid.trim();
  if (!uid || !credentials.password) return loginFailure('Missing uid or password');
  if (!ref.guard()) return loginFailure('Mobile session stopped');
  const profile = client.getProfile();
  const deviceId = randomUUID();
  const familyDeviceId = randomUUID();
  try {
    const key = await fetchPasswordKey(client, { deviceId });
    if (!ref.guard()) return loginFailure('Mobile session stopped');
    const encryptedPassword = encryptMobilePasswordV1({ ...key, password: credentials.password, passwordPrefix: profile.passwordPrefix });
    const inner = {
      client_input_params: { contact_point: uid, password: encryptedPassword, device_id: deviceId, family_device_id: familyDeviceId, secure_family_device_id: randomUUID(), event_flow: 'login_manual', event_step: 'home_page', headers_infra_flow_id: randomUUID(), login_attempt_count: 1, try_num: 1, machine_id: '' },
      server_params: { waterfall_id: randomUUID(), device_id: deviceId, family_device_id: familyDeviceId, credential_type: 'password', server_login_source: 'login', two_step_login_type: 'one_step_login', is_from_logged_out: 1, latency_instance_id: Date.now() },
    };
    const frames = await client.altGraphqlCall({
      ...resolveMobileOperation('mobile.loginScreen', registry),
      customHeaders: buildScreenHeaders(profile),
      variables: buildScreenParams(profile, profile.loginScreenAppId, inner, [{ value: ['BLUEPRINT_TEST_GUTTER'], design_system_name: 'FDS' }]),
    });
    const outcome = await resolveScreenLoginToken(client, frames[0], credentials, deviceId, familyDeviceId, ref, registry);
    if (!outcome.ok || !commitToken(client, ref, outcome.accessToken)) return loginFailure(outcome.ok ? 'Mobile session stopped' : outcome.error);
    const cookies = await getSessionCookies(client, uid, registry);
    if (client.getStopState().stopped || client.isSignalAborted() || (cookies === null && !ref.guard())) {
      return loginFailure('Mobile session stopped');
    }
    return { success: true, accessToken: cookies?.accessToken ?? outcome.accessToken, sessionCookies: cookies?.sessionCookies ?? '' };
  } catch (error: unknown) {
    return loginFailure(error instanceof Error ? error.message : 'Screen login failed');
  }
}

async function submitRestTwoFactor(
  client: MobileHttpClient, loginUrl: string, uid: string, deviceId: string, encryptedPassword: string, mfa: { readonly firstFactor: string; readonly uid: number }, secret: string, ref: AuthGuardRef,
): Promise<MobileLoginResult> {
  if (!ref.guard()) return loginFailure('Mobile session stopped');
  let twoFactorCode: string;
  try { twoFactorCode = generateTotp(secret); } catch { return loginFailure('Failed to generate TOTP code'); }
  const profile = client.getProfile();
  const fk = profile.formKeys;
  const params = new URLSearchParams({
    locale: client.getLocale(), format: 'json', email: uid, device_id: deviceId, access_token: appAccessToken(profile),
    generate_session_cookies: 'true', generate_machine_id: '1', twofactor_code: twoFactorCode, credentials_type: 'two_factor',
    error_detail_type: 'button_with_disabled', first_factor: mfa.firstFactor, password: encryptedPassword, userid: String(mfa.uid),
    machine_id: mfa.firstFactor, client_country_code: client.getCountryCode(), [fk.friendlyName]: 'authenticate', [fk.callerClass]: profile.authCallerClass,
  });
  const frames = await client.restCall({ url: loginUrl, body: params.toString(), customHeaders: buildRestHeaders(profile) });
  const frame = isRestLoginFrame(frames);
  if (frame === undefined || (frame['error'] !== undefined && frame['error'] !== null)) return loginFailure('Two-factor REST login failed');
  return finalizeRestLogin(client, frame, ref);
}

/** Authenticates using the mobile REST login endpoint (`V2` password encryption + HTTP `406` local TOTP 2FA). */
export async function loginRestFlow(client: MobileHttpClient, credentials: MobileCredentials): Promise<MobileLoginResult> {
  const ref: AuthGuardRef = { guard: client.captureSessionGuard() };
  const uid = credentials.uid.trim();
  if (!uid || !credentials.password) return loginFailure('Missing uid or password');
  if (!ref.guard()) return loginFailure('Mobile session stopped');
  const profile = client.getProfile();
  const fk = profile.formKeys;
  const deviceId = randomUUID();
  const adId = randomUUID();
  const loginUrl = `${profile.origins.altGraph}${profile.paths.restLogin}`;
  try {
    const key = await fetchPasswordKey(client, { deviceId });
    if (!ref.guard()) return loginFailure('Mobile session stopped');
    const encryptedPassword = encryptMobilePasswordV2({ ...key, password: credentials.password, passwordPrefix: profile.passwordPrefix });
    const params = new URLSearchParams({
      adid: adId, format: 'json', device_id: deviceId, email: uid, password: encryptedPassword,
      generate_analytics_claim: '1', generate_session_cookies: '1', community_id: '', cpl: 'true', try_num: '1',
      family_device_id: randomUUID(), credentials_type: 'password', enroll_misauth: 'false',
      error_detail_type: 'button_with_disabled', source: 'login', machine_id: generateMachineId(), [fk.metaInfo]: '',
      advertiser_id: adId, currently_logged_in_userid: '0', locale: client.getLocale(), client_country_code: client.getCountryCode(),
      [fk.friendlyName]: 'authenticate', [fk.callerClass]: profile.authCallerClass, access_token: appAccessToken(profile),
    });
    const frames = await client.restCall({ url: loginUrl, body: params.toString(), customHeaders: buildRestHeaders(profile) });
    const frame = isRestLoginFrame(frames);
    if (frame === undefined) return loginFailure('Malformed REST login response');
    if (frame['error'] === undefined || frame['error'] === null) return finalizeRestLogin(client, frame, ref);
    const mfa = extractRestMfa(frame);
    if (mfa === undefined) return loginFailure('REST login rejected');
    if (!credentials.twoFactorSecret) return loginFailure('Missing twoFactorSecret');
    return await submitRestTwoFactor(client, loginUrl, uid, deviceId, encryptedPassword, mfa, credentials.twoFactorSecret, ref);
  } catch (error: unknown) {
    return loginFailure(error instanceof Error ? error.message : 'REST login failed');
  }
}

/** Switches the active mobile profile via `mobile.switchProfile`. */
export async function switchProfile(client: MobileHttpClient, profileId: string, registry?: MobileOperationLookup): Promise<Record<string, unknown> | null> {
  const guard = client.captureSessionGuard();
  const trimmed = profileId.trim();
  if (!guard() || trimmed.length === 0) return null;
  try {
    const frames = await client.altGraphqlCall({
      ...resolveMobileOperation('mobile.switchProfile', registry),
      analyticsTags: ['At_Connection', 'GraphServices'],
      variables: {
        main_profile_picture_size: 120, profileID: trimmed, profile_switcher_connection_first: 10,
        nt_context: buildScreenContext(client.getProfile()), scale: '3', additional_profile_picture_size: 120,
      },
    });
    return guard() ? (frames[0] ?? null) : null;
  } catch { return null; }
}
