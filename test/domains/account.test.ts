import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios, { type AxiosAdapter } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import { isRecord, readString } from '../../src/core/utils/guard.js';
import type { PageDriver, TransportAdapter } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import { HttpTransport } from '../../src/core/transport/http-transport.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import { validateManifestDocument, validatePresetDocument } from '../../src/registry/validator.js';
import {
  changePassword,
  deleteContactPoint,
  getBulkRouteTokens,
  getPostIdFromUrl,
  getProfileAboutSection,
  getProfileBirthday,
  getProfileCreationDate,
  getProfileFriendCount,
  getProfileHeader,
  getProfileHovercard,
  getProfileInfoSections,
  getProfileOverview,
  isSecurityChangeBlocked,
  listAccountFriends,
  listContactPoints,
  listDeviceSessions,
  listOwnedPages,
  listProfileFollowers,
  listProfileFollowing,
  listProfileFriends,
  listProfilePhotos,
  logoutDevices,
  reauthenticatePassword,
  removeUnusedEmails,
  resolveEntityIdFromUrl,
  resolveRedirectUrl,
  rotateTwoFactorSecret,
  searchProfiles,
  setProfileLock,
  switchActor,
  updateEducationExperience,
  updateLanguageLocale,
  updatePostPrivacy,
  updatePrivacySetting,
  updatePrivacyToggle,
  updateProfileAddress,
  updateProfileAvatar,
  updateProfileBio,
  updateProfileCover,
  updateProfileGender,
  updateProfileName,
  updateProfileWebsite,
  updateWorkExperience,
} from '../../src/domains/account/index.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

async function buildAccountRegistry(): Promise<OperationRegistry> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const accountRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/account.json'), 'utf8'),
  );
  const presets = validatePresetDocument(presetsRaw);
  const manifest = validateManifestDocument(accountRaw, new Set(Object.keys(presets)));
  return OperationRegistry.create({ bundled: { presets, operations: manifest.operations } });
}

describe('domains/account profile and settings', () => {
  it('preserves sample account operations and reads header, hovercard, friend count, and creation date', async () => {
    const registry = await buildAccountRegistry();
    expect(registry.resolve('account.viewerProfile').docId).toBe('1000000000000001');
    expect(registry.resolve('account.updateBio').docId).toBe('1000000000000002');

    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });
    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        if (request.operationKey === 'account.viewerProfile') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                viewer: {
                  actor: {
                    id: '10001',
                    name: 'Alice Example',
                    url: 'https://web.example.invalid/10001',
                  },
                },
              },
            }),
          };
        }
        if (request.operationKey === 'account.hovercard') {
          return {
            status: 200,
            body: JSON.stringify({
              data: { node: { hovercard_renderer: { user: { id: '10001', name: 'Alice Hover' } } } },
            }),
          };
        }
        if (request.operationKey === 'account.tilesFeed') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                node: {
                  profile_tile_sections: {
                    edges: [{ node: { subtitle: { text: '1,234 friends' } } }],
                  },
                },
              },
            }),
          };
        }
        if (request.operationKey === 'account.profileTransparency') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                page: {
                  pages_transparency_info: {
                    history_items: [{ item_type: 'CREATION', event_time: 1700000000 }],
                  },
                },
              },
            }),
          };
        }
        throw new Error(`Unexpected op ${request.operationKey}`);
      },
    };
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });
    const ctx = { executor, session };

    const header = await getProfileHeader(ctx, '10001');
    expect(header.id).toBe('10001');
    expect(header.name).toBe('Alice Example');

    const hover = await getProfileHovercard(ctx, '10001');
    expect(hover).toMatchObject({ id: '10001', name: 'Alice Hover', isPage: false });

    const friends = await getProfileFriendCount(ctx, '10001');
    expect(friends).toEqual({ text: '1,234 friends', count: 1234 });

    const createdAt = await getProfileCreationDate(ctx, '20002');
    expect(createdAt).toBe(1700000000);
  });

  it('fetches bulk route tokens via HttpTransport.requestRaw and parses directory/about sections', async () => {
    const registry = await buildAccountRegistry();
    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });

    const adapter = vi.fn<AxiosAdapter>(async (config) => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
      data: 'for (;;);' + JSON.stringify({
        payload: {
          payloads: {
            '/10001/directory_contact_info': {
              result: { exports: { rootView: { props: { rawSectionToken: 'raw-1', collectionToken: 'col-1', sectionToken: 'sec-1' } } } },
            },
            '/10001/directory_personal_details': {
              result: { exports: { rootView: { props: { rawSectionToken: 'raw-2', collectionToken: 'col-2', sectionToken: 'sec-2' } } } },
            },
            '/10001/about_overview': {
              result: { exports: { rootView: { props: { rawSectionToken: 'raw-3', collectionToken: 'col-3', sectionToken: 'sec-3' } } } },
            },
            '/10001/about_basic_info': {
              result: { exports: { rootView: { props: { rawSectionToken: 'raw-4', collectionToken: 'col-4', sectionToken: 'sec-4' } } } },
            },
          },
        },
      }),
    }));
    const http = new HttpTransport({ axiosInstance: axios.create({ adapter }), maxRetries: 0 });
    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        if (request.operationKey === 'account.viewerProfile') {
          return { status: 200, body: JSON.stringify({ data: { viewer: { actor: { id: '10001', name: 'Alice' } } } }) };
        }
        const colToken = String(request.variables['collectionToken'] ?? '');
        if (colToken === 'col-1') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                user: {
                  about_app_sections: {
                    nodes: [{
                      activeCollections: {
                        nodes: [{
                          style_renderer: {
                            profile_field_sections: [
                              { field_section_type: 'directory_phone', profile_fields: { nodes: [{ field_type: 'profile_phone', title: { text: '+15550001' } }] } },
                              { field_section_type: 'directory_email', profile_fields: { nodes: [{ field_type: 'profile_email', title: { text: 'alice@example.invalid' } }] } },
                            ],
                          },
                        }],
                      },
                    }],
                  },
                },
              },
            }),
          };
        }
        if (colToken === 'col-2') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                user: {
                  about_app_sections: {
                    nodes: [{
                      activeCollections: {
                        nodes: [{
                          style_renderer: {
                            profile_field_sections: [
                              { field_section_type: 'directory_birthday', profile_fields: { nodes: [{ field_type: 'birthday', title: { text: 'June 15, 1995' } }] } },
                              { field_section_type: 'directory_gender', profile_fields: { nodes: [{ field_type: 'gender', title: { text: 'Female' } }] } },
                            ],
                          },
                        }],
                      },
                    }],
                  },
                },
              },
            }),
          };
        }
        return { status: 200, body: JSON.stringify({ data: { user: { about_app_sections: { nodes: [] } } } }) };
      },
    };
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });
    const ctx = { executor, session, http };

    const tokens = await getBulkRouteTokens(ctx, ['/10001/directory_contact_info']);
    expect(tokens['/10001/directory_contact_info']).toEqual({
      rawSectionToken: 'raw-1',
      collectionToken: 'col-1',
      sectionToken: 'sec-1',
    });

    const sections = await getProfileInfoSections(ctx, '10001', ['DIRECTORY_CONTACT_INFO', 'DIRECTORY_PERSONAL_DETAILS']);
    expect(sections.DIRECTORY_CONTACT_INFO?.phoneNumber).toBe('+15550001');
    expect(sections.DIRECTORY_CONTACT_INFO?.emailAddress).toBe('alice@example.invalid');
    expect(sections.DIRECTORY_PERSONAL_DETAILS?.birthday).toBe('June 15, 1995');

    await expect(getProfileBirthday(ctx, '10001')).resolves.toBe('June 15, 1995');
    const overview = await getProfileOverview(ctx, '10001');
    expect(overview.header.name).toBe('Alice');
    await expect(getProfileAboutSection(ctx, '10001', 'ABOUT_OVERVIEW')).resolves.toBeDefined();
  });

  it('updates profile fields, lock state, and settings cleanly', async () => {
    const registry = await buildAccountRegistry();
    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });
    const dispatched: Array<{ key: string; docId: string | undefined; vars: Readonly<Record<string, unknown>> }> = [];

    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        dispatched.push({ key: request.operationKey, docId: request.docId, vars: request.variables });
        if (request.operationKey === 'account.validateName') {
          return { status: 200, body: JSON.stringify({ data: { identity_management: { validate_name: { error_message: null } } } }) };
        }
        if (request.operationKey === 'account.updateBio') {
          expect(request.docId).toBe('1000000000000002');
          return { status: 200, body: JSON.stringify({ data: { profile_bio_update: { profile: { id: '10001' } } } }) };
        }
        if (request.operationKey === 'account.locationTypeahead') {
          return { status: 200, body: JSON.stringify({ data: { city_street_search: { street_results: { edges: [{ node: { page: { id: '9001' } } }] } } } }) };
        }
        if (request.operationKey === 'account.profileHubsTypeahead') {
          return { status: 200, body: JSON.stringify({ data: { viewer: { eligible_hubs: { nodes: [{ id: '8001', name: 'Tech Corp' }] } } } }) };
        }
        if (request.operationKey === 'account.updateLanguageLocale') {
          return { status: 200, body: JSON.stringify({ data: { updateLanguageLocale: { success: true } } }) };
        }
        return {
          status: 200,
          body: JSON.stringify({
            data: {
              identity_name_update: { ok: true },
              profile_picture_set: { profile: { id: '10001', profile_photo: { id: '7001' } } },
              privacy_selector_save: { ok: true },
              user_update_cover_photo: { user: { id: '10001' } },
              gender_profile_field_save: { gender: 'FEMALE' },
              websites_save: { introcard_profile_tile_view: { id: '1' } },
              current_city_profile_field_save: { introcard_profile_tile_view: { view_style_edit_renderer: { ok: true } } },
              wem_private_sharing_bundle: { enabled: true },
              work_experience_save: { work_experience: { id: 'w1' } },
              education_experience_save: { education_experience: { id: 'e1' } },
            },
          }),
        };
      },
    };
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });
    const ctx = { executor, session };

    await expect(updateProfileName(ctx, { firstName: 'Alice', lastName: 'Smith' })).resolves.toMatchObject({ success: true });
    await expect(updateProfileBio(ctx, 'Hello world')).resolves.toMatchObject({ success: true });
    await expect(updateProfileAvatar(ctx, { photoId: '5001', privacy: 'FRIENDS' })).resolves.toMatchObject({ success: true });
    await expect(updateProfileCover(ctx, { photoId: '5002' })).resolves.toMatchObject({ success: true });
    await expect(updateProfileGender(ctx, 'FEMALE')).resolves.toMatchObject({ success: true });
    await expect(updateProfileWebsite(ctx, 'https://example.invalid')).resolves.toMatchObject({ success: true });
    await expect(updateProfileAddress(ctx, 'San Francisco')).resolves.toMatchObject({ success: true });
    await expect(setProfileLock(ctx, true)).resolves.toMatchObject({ success: true });
    await expect(updateWorkExperience(ctx, 'Tech Corp')).resolves.toMatchObject({ success: true });
    await expect(updateEducationExperience(ctx, 'State University', { schoolType: 'college' })).resolves.toMatchObject({ success: true });
    await expect(updateLanguageLocale(ctx, 'en_US')).resolves.toBe(true);

    expect(dispatched.some((d) => d.key === 'account.updatePostPrivacy')).toBe(true);
    await expect(updateProfileBio(ctx, '   ')).rejects.toBeInstanceOf(MetaGraphError);

    // Regression: updateProfileName must abort and return success:false if validateProfileName rejects
    let updateNameDispatched = false;
    const rejectingTransport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        if (request.operationKey === 'account.validateName') {
          return { status: 200, body: JSON.stringify({ data: { identity_management: { validate_name: { error_message: 'Rejected' } } } }) };
        }
        updateNameDispatched = true;
        return { status: 200, body: JSON.stringify({ data: { identity_name_update: { ok: true } } }) };
      },
    };
    const rejectingExec = new GraphExecutor({ registry, session, httpTransport: rejectingTransport });
    const rejectedName = await updateProfileName({ executor: rejectingExec, session }, { firstName: 'Bad', lastName: 'Name' });
    expect(rejectedName.success).toBe(false);
    expect(updateNameDispatched).toBe(false);
  });
});

describe('domains/account security and contact', () => {
  it('detects security blocks, handles 2-step email challenge on changePassword, and manages devices/privacy', async () => {
    const registry = await buildAccountRegistry();
    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });
    let passAttempts = 0;
    let verifiedEmailChallenge = false;

    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        if (request.operationKey === 'account.twoFactorSettingsDialog') {
          return {
            status: 200,
            body: JSON.stringify({ errors: [{ message: 'Blocked', description: JSON.stringify({ challenge_type: 'block' }) }] }),
          };
        }
        if (request.operationKey === 'account.checkSensitiveActionChallenge') {
          return { status: 200, body: JSON.stringify({ data: { two_factor_default_method: { method: { method: 'EMAIL' } } } }) };
        }
        if (request.operationKey === 'account.changePassword') {
          passAttempts += 1;
          if (passAttempts === 1 && !verifiedEmailChallenge) {
            return {
              status: 200,
              body: JSON.stringify({
                errors: [{ message: 'Challenge required', description: JSON.stringify({ encrypted_context: 'enc-ctx-1' }) }],
              }),
            };
          }
          return { status: 200, body: JSON.stringify({ data: { password_change: { ok: true } } }) };
        }
        if (request.operationKey === 'account.twoStepRoot') {
          return {
            status: 200,
            body: JSON.stringify({
              data: { two_factor_default_method: { method: { method: 'EMAIL', method_representation: 'a***@example.invalid' } } },
            }),
          };
        }
        if (request.operationKey === 'account.twoStepSendCode') {
          return { status: 200, body: JSON.stringify({ data: { two_step_send_notification: { is_success: true } } }) };
        }
        if (request.operationKey === 'account.twoStepValidateCode') {
          const codeObj = request.variables['code'];
          const codeVal = isRecord(codeObj) ? readString(codeObj, 'sensitive_string_value') : undefined;
          verifiedEmailChallenge = codeVal === '654321';
          return { status: 200, body: JSON.stringify({ data: { two_factor_validate_code: { is_code_valid: verifiedEmailChallenge } } }) };
        }
        if (request.operationKey === 'account.listDevices') {
          return {
            status: 200,
            body: JSON.stringify({ data: { fxcal_settings: { node: { sessions_data_v2: [{ id: 'sess-1', name: 'Chrome' }] } } } }),
          };
        }
        if (request.operationKey === 'account.logoutDevices') {
          return { status: 200, body: JSON.stringify({ data: { fxcal_settings_logout_session: { ok: true } } }) };
        }
        return { status: 200, body: JSON.stringify({ data: { update_usf_toggle: { ok: true }, privacy_selector_save: { ok: true } } }) };
      },
    };
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });
    const ctx = {
      executor,
      session,
      mailInbox: {
        waitForMessage: async () => ({
          from: 'sec@example.invalid',
          subject: 'Code',
          body: 'Use 654321 to confirm',
          receivedAt: Date.now(),
        }),
      },
    };

    await expect(isSecurityChangeBlocked(ctx)).resolves.toBe(true);
    await expect(changePassword(ctx, { oldPassword: 'old', newPassword: 'new', codeTimeoutMs: 50 })).resolves.toMatchObject({ success: true });
    expect(passAttempts).toBe(2);

    const devices = await listDeviceSessions(ctx);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.id).toBe('sess-1');
    await expect(logoutDevices(ctx)).resolves.toMatchObject({ success: true });

    await expect(updatePrivacyToggle(ctx, 'NODE_1', true)).resolves.toMatchObject({ success: true });
    await expect(updatePrivacySetting(ctx, { state: 'FRIENDS', type: 'TYPE_1', scope: '123' })).resolves.toMatchObject({ success: true });
    await expect(updatePostPrivacy(ctx, '999888', 'SELF')).resolves.toMatchObject({ success: true });
  });

  it('rotates 2FA secret using local TOTP and deletes unused contact emails with reauth fallback', async () => {
    const registry = await buildAccountRegistry();
    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });
    let reauthed = false;
    let submittedTotpCode = '';

    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        if (request.operationKey === 'account.twoFactorSelectMethod') {
          return { status: 200, body: JSON.stringify({ data: { ready: true } }) };
        }
        if (request.operationKey === 'account.twoFactorStatus') {
          return { status: 200, body: JSON.stringify({ data: { fxcal_settings: { node: { two_factor_data_v2: { totp_seeds: [] } } } } }) };
        }
        if (request.operationKey === 'account.twoFactorGenerateTotp') {
          return {
            status: 200,
            body: JSON.stringify({ data: { two_factor_generate_totp_key: { totp_key: { key_text: 'GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ' } } } }),
          };
        }
        if (request.operationKey === 'account.twoFactorEnableTotp') {
          const input = request.variables['input'];
          submittedTotpCode = isRecord(input) ? (readString(input, 'verification_code') ?? '') : '';
          return { status: 200, body: JSON.stringify({ data: { two_factor_enable_totp: { success: /^\d{6}$/.test(submittedTotpCode) } } }) };
        }
        if (request.operationKey === 'account.listContactPoints') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                fxcal_settings: {
                  node: {
                    all_contact_points: [
                      { contact_point_type: 'EMAIL', normalized_contact_point: 'keep@example.invalid' },
                      { contact_point_type: 'EMAIL', normalized_contact_point: 'drop@hotmail.com' },
                      { contact_point_type: 'PHONE_NUMBER', normalized_contact_point: '+15550009' },
                    ],
                  },
                },
              },
            }),
          };
        }
        if (request.operationKey === 'account.reauthPassword') {
          reauthed = true;
          return { status: 200, body: JSON.stringify({ data: { password_reauth: { is_reauth_successful: true } } }) };
        }
        if (request.operationKey === 'account.deleteContactPoint') {
          if (!reauthed) {
            return { status: 200, body: JSON.stringify({ errors: [{ message: 'Reauth required' }] }) };
          }
          return { status: 200, body: JSON.stringify({ data: { fxcal_settings_delete_contact_point: { ok: true } } }) };
        }
        throw new Error(`Unexpected op ${request.operationKey}`);
      },
    };
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });
    const ctx = { executor, session };

    const rotated = await rotateTwoFactorSecret(ctx);
    expect(rotated.success).toBe(true);
    expect(rotated.secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(submittedTotpCode).toMatch(/^\d{6}$/);

    const reauthRes = await reauthenticatePassword(ctx, 'secret-pw');
    expect(reauthRes.success).toBe(true);
    reauthed = false;

    const contacts = await listContactPoints(ctx);
    expect(contacts).toHaveLength(3);

    const summary = await removeUnusedEmails(ctx, {
      keepEmail: 'keep@example.invalid',
      password: 'secret-pw',
      allowedEmailDomains: ['hotmail.com'],
    });
    expect(summary).toEqual({
      deleted: ['drop@hotmail.com'],
      skippedUnsupported: ['+15550009'],
      failed: [],
    });

    await expect(deleteContactPoint(ctx, '   ')).rejects.toBeInstanceOf(MetaGraphError);
  });
});

describe('domains/account actor-switch and scan', () => {
  it('switches actors via already_active, GraphQL, REST fallback, and browser navigation fallback', async () => {
    const registry = await buildAccountRegistry();
    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });

    let failGraphql = false;
    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        expect(request.operationKey).toBe('account.switchProfile');
        if (failGraphql) {
          return { status: 200, body: JSON.stringify({ errors: [{ message: 'switch failed' }] }) };
        }
        return { status: 200, body: JSON.stringify({ data: { profile_switch: { ok: true } } }) };
      },
    };
    let failRest = false;
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      if (failRest) return { status: 500, statusText: 'ERR', headers: {}, config, data: 'fail' };
      return { status: 302, statusText: 'Found', headers: { location: '/home' }, config, data: '' };
    });
    const http = new HttpTransport({ axiosInstance: axios.create({ adapter }), maxRetries: 0 });
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });

    // Already active
    await expect(switchActor({ executor, session, http }, { targetActorId: '10001' })).resolves.toEqual({
      switched: true,
      activeActorId: '10001',
      method: 'already_active',
    });

    // GraphQL success updates SessionStore actorId
    await expect(switchActor({ executor, session, http }, { targetActorId: '20002' })).resolves.toEqual({
      switched: true,
      activeActorId: '20002',
      method: 'graphql',
    });
    expect(session.getActiveActorId()).toBe('20002');

    // REST fallback when GraphQL fails
    failGraphql = true;
    await expect(switchActor({ executor, session, http }, { targetActorId: '30003' })).resolves.toEqual({
      switched: true,
      activeActorId: '30003',
      method: 'rest',
    });
    expect(session.getActiveActorId()).toBe('30003');

    // Missing page.goto throws MetaGraphError(validation) when browser fallback requested
    failRest = true;
    const minimalPage: PageDriver = { evaluate: async <T>() => true as T, cookies: async () => [] };
    await expect(
      switchActor({ executor, session, http, page: minimalPage }, { targetActorId: '40004', useBrowserFallback: true }),
    ).rejects.toMatchObject({ category: 'validation' });

    // Unverified browser navigation (actor cookie never updates) must reject instead of falsely succeeding
    const unverifiedPage: PageDriver = {
      ...minimalPage,
      url: () => 'https://web.example.invalid/',
      goto: async () => undefined,
      cookies: async () => [{ name: DEFAULT_WIRE_PROFILE.cookies.activeActorId, value: '30003' }],
    };
    await expect(
      switchActor({ executor, session, http, page: unverifiedPage }, { targetActorId: '40004', useBrowserFallback: true }),
    ).rejects.toMatchObject({ category: 'upstream' });
    expect(session.getActiveActorId()).toBe('30003');

    // Verified browser fallback exits the interstitial switch route to origin '/' and merges synced cookies
    const visited: string[] = [];
    let currentUrl = 'https://web.example.invalid/';
    let switchedCookie = '30003';
    const navPage: PageDriver = {
      ...minimalPage,
      url: () => currentUrl,
      cookies: async () => [
        { name: DEFAULT_WIRE_PROFILE.cookies.userId, value: '10001' },
        { name: DEFAULT_WIRE_PROFILE.cookies.activeActorId, value: switchedCookie },
        { name: 'synced_flag', value: 'yes' },
      ],
      goto: async (url) => {
        visited.push(url);
        currentUrl = url;
        if (url === `${DEFAULT_WIRE_PROFILE.origins.web}/`) switchedCookie = '40004';
      },
    };
    await expect(
      switchActor({ executor, session, http, page: navPage }, { targetActorId: '40004', useBrowserFallback: true }),
    ).resolves.toEqual({ switched: true, activeActorId: '40004', method: 'browser_navigation' });
    expect(visited[0]).toContain('page_id=40004');
    expect(visited[1]).toBe(`${DEFAULT_WIRE_PROFILE.origins.web}/`);
    expect(session.getActiveActorId()).toBe('40004');
    expect(session.getCookieHeader()).toContain('synced_flag=yes');

    // Regression: REST redirect to /login or /checkpoint/ must NOT count as a valid switch
    const loginRedirectAdapter = vi.fn<AxiosAdapter>(async (config) => ({
      status: 302, statusText: 'Found', headers: { location: 'https://web.example.invalid/login' }, config, data: '',
    }));
    const checkpointRedirectAdapter = vi.fn<AxiosAdapter>(async (config) => ({
      status: 302, statusText: 'Found', headers: { location: 'https://web.example.invalid/checkpoint/gate' }, config, data: '',
    }));
    await expect(
      switchActor(
        { executor, session, http: new HttpTransport({ axiosInstance: axios.create({ adapter: loginRedirectAdapter }), maxRetries: 0 }) },
        { targetActorId: '50005' },
      ),
    ).rejects.toMatchObject({ category: 'upstream' });
    expect(session.getActiveActorId()).toBe('40004');

    await expect(
      switchActor(
        { executor, session, http: new HttpTransport({ axiosInstance: axios.create({ adapter: checkpointRedirectAdapter }), maxRetries: 0 }) },
        { targetActorId: '50005' },
      ),
    ).rejects.toMatchObject({ category: 'upstream' });
    expect(session.getActiveActorId()).toBe('40004');
  });

  it('paginates search, collections, owned pages, friends, and resolves redirects/URL entities without external scrapers', async () => {
    const registry = await buildAccountRegistry();
    const session = new SessionStore({
      cookies: 'session_uid=10001',
      fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
    });

    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      const url = config.url ?? '';
      if (url.includes('bulk-route-definitions')) {
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          config,
          data: 'for (;;);' + JSON.stringify({
            payload: {
              payloads: {
                '/10001/followers/': { result: { exports: { rootView: { props: { collectionToken: 'col-fol' } } } } },
                '/10001/following/': { result: { exports: { rootView: { props: { collectionToken: 'col-ing' } } } } },
                '/10001/friends_all/': { result: { exports: { rootView: { props: { collectionToken: 'col-fr' } } } } },
                '/10001/photos_by': { result: { exports: { rootView: { props: { collectionToken: 'col-ph' } } } } },
              },
            },
          }),
        };
      }
      if (url.includes('/share/r/short1')) {
        return { status: 302, statusText: 'Found', headers: { location: 'https://web.example.invalid/reel/99887766/' }, config, data: '' };
      }
      return { status: 200, statusText: 'OK', headers: {}, config, data: '' };
    });
    const http = new HttpTransport({ axiosInstance: axios.create({ adapter }), maxRetries: 0 });

    const transport: TransportAdapter = {
      name: 'http',
      send: async (request) => {
        if (request.operationKey === 'account.searchProfiles') {
          const cursor = request.variables['cursor'];
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                serpResponse: {
                  results: {
                    edges: [{ relay_rendering_strategy: { id: cursor ? 'u2' : 'u1', name: 'User' } }],
                    page_info: { has_next_page: !cursor, end_cursor: cursor ? undefined : 'p2' },
                  },
                },
              },
            }),
          };
        }
        if (request.operationKey === 'account.listProfilePhotos') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                node: {
                  pageItems: {
                    edges: [{ node: { node: { id: 'img-1', viewer_image: { uri: 'https://cdn.example.invalid/1.jpg' } } } }],
                    page_info: { has_next_page: false },
                  },
                },
              },
            }),
          };
        }
        if (
          request.operationKey === 'account.listFollowers'
          || request.operationKey === 'account.listFollowing'
          || request.operationKey === 'account.listFriends'
        ) {
          return {
            status: 200,
            body: JSON.stringify({
              data: { node: { pageItems: { edges: [{ node: { id: 'n-1', name: 'Node' } }], page_info: { has_next_page: false } } } },
            }),
          };
        }
        if (request.operationKey === 'account.listOwnedPages') {
          return {
            status: 200,
            body: JSON.stringify({
              data: {
                viewer: {
                  actor: {
                    additional_profiles_with_biz_tools: {
                      edges: [{ node: { id: 'pg-1', name: 'Biz Page', delegate_page_id: 'del-1' } }],
                      page_info: { has_next_page: false },
                    },
                  },
                },
              },
            }),
          };
        }
        if (request.operationKey === 'account.listAccountFriends') {
          return {
            status: 200,
            body: JSON.stringify({
              data: { user: { friends: { edges: [{ node: { id: '12345', name: 'Friend One' } }], page_info: { has_next_page: false } } } },
            }),
          };
        }
        if (request.operationKey === 'account.resolveLinkEntity') {
          return {
            status: 200,
            body: JSON.stringify({
              data: { link_preview: { share_scrape_data: JSON.stringify({ share_params: ['1000998877'] }) } },
            }),
          };
        }
        if (request.operationKey === 'account.shareSheetPreview') {
          return {
            status: 200,
            body: JSON.stringify({ data: { link_preview: { story: { post_id: '44556677' } } } }),
          };
        }
        throw new Error(`Unexpected op ${request.operationKey}`);
      },
    };
    const executor = new GraphExecutor({ registry, session, httpTransport: transport });
    const ctx = { executor, session, http };

    const searched = await searchProfiles(ctx, 'alice');
    expect(searched.items).toHaveLength(2);
    expect(searched.pagesFetched).toBe(2);

    await expect(listProfileFollowers(ctx, '10001')).resolves.toMatchObject({ items: [{ id: 'n-1', name: 'Node' }] });
    await expect(listProfileFollowing(ctx, '10001')).resolves.toMatchObject({ items: [{ id: 'n-1', name: 'Node' }] });
    await expect(listProfileFriends(ctx, '10001', 'Node')).resolves.toMatchObject({ items: [{ id: 'n-1', name: 'Node' }] });
    await expect(listProfilePhotos(ctx, '10001')).resolves.toMatchObject({
      items: [{ id: 'img-1', uri: 'https://cdn.example.invalid/1.jpg' }],
    });
    await expect(listOwnedPages(ctx)).resolves.toMatchObject({
      items: [{ pageId: 'pg-1', name: 'Biz Page', delegatePageId: 'del-1' }],
    });
    await expect(listAccountFriends(ctx)).resolves.toMatchObject({
      items: [{ id: '12345', name: 'Friend One' }],
    });

    await expect(resolveRedirectUrl(ctx, 'https://web.example.invalid/share/r/short1')).resolves.toBe(
      'https://web.example.invalid/reel/99887766/',
    );
    await expect(resolveEntityIdFromUrl(ctx, 'https://web.example.invalid/posts/778899')).resolves.toEqual({
      id: '778899',
      source: 'direct_url',
      resolvedUrl: 'https://web.example.invalid/posts/778899',
    });
    await expect(resolveEntityIdFromUrl(ctx, 'https://web.example.invalid/share/r/short1')).resolves.toEqual({
      id: '99887766',
      source: 'redirect',
      resolvedUrl: 'https://web.example.invalid/reel/99887766/',
    });
    await expect(resolveEntityIdFromUrl(ctx, 'https://web.example.invalid/alice.vanity')).resolves.toEqual({
      id: '1000998877',
      source: 'graphql',
      resolvedUrl: 'https://web.example.invalid/alice.vanity',
    });
    await expect(getPostIdFromUrl(ctx, 'https://web.example.invalid/some-post')).resolves.toBe('44556677');

    // Regression: resolveRedirectUrl enforces http:/https: on initial URL and redirect hops
    const fileHopAdapter = vi.fn<AxiosAdapter>(async (config) => ({
      status: 302, statusText: 'Found', headers: { location: 'file:///etc/passwd' }, config, data: '',
    }));
    const fileHttp = new HttpTransport({ axiosInstance: axios.create({ adapter: fileHopAdapter }), maxRetries: 0 });
    await expect(resolveRedirectUrl({ executor, session, http: fileHttp }, 'file:///etc/passwd')).rejects.toMatchObject({
      category: 'validation',
    });
    expect(fileHopAdapter).not.toHaveBeenCalled();
    await expect(resolveRedirectUrl({ executor, session, http: fileHttp }, 'https://web.example.invalid/share/r/bad')).rejects.toMatchObject({
      category: 'validation',
    });

    // Regression: malformed share_scrape_data throws MetaGraphError('upstream') rather than raw SyntaxError
    const badJsonTransport: TransportAdapter = {
      name: 'http',
      send: async () => ({ status: 200, body: JSON.stringify({ data: { link_preview: { share_scrape_data: '{not-valid-json' } } }) }),
    };
    const badJsonExec = new GraphExecutor({ registry, session, httpTransport: badJsonTransport });
    await expect(resolveEntityIdFromUrl({ executor: badJsonExec, session }, 'https://web.example.invalid/bad.vanity')).rejects.toMatchObject({
      category: 'upstream',
    });

    // Regression: 16+ digit unquoted BigInt UIDs inside share_scrape_data preserve exact precision
    const bigIntTransport: TransportAdapter = {
      name: 'http',
      send: async () => ({
        status: 200,
        body: JSON.stringify({
          data: {
            link_preview: {
              share_scrape_data: '{"share_params":[61551234567890123]}',
            },
          },
        }),
      }),
    };
    const bigIntExec = new GraphExecutor({ registry, session, httpTransport: bigIntTransport });
    await expect(
      resolveEntityIdFromUrl({ executor: bigIntExec, session }, 'https://web.example.invalid/bigint.profile'),
    ).resolves.toEqual({
      id: '61551234567890123',
      source: 'graphql',
      resolvedUrl: 'https://web.example.invalid/bigint.profile',
    });
  });
});
