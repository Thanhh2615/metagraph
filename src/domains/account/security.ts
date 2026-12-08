import { MetaGraphError, type RawGraphError } from '../../core/protocol/errors.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import { generateTotp } from '../../core/utils/totp.js';
import {
  type DomainCallOptions,
  type DomainContext,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
} from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { resolveActorId } from './profile.js';
import type {
  ChangePasswordOptions,
  ChangePrivacyOptions,
  DeviceSession,
  MutationOutcome,
  PrivacyState,
  TwoFactorRotationResult,
  TwoStepChallengeInfo,
} from './types.js';

const DEFAULT_CODE_TIMEOUT_MS = 30_000;
const CODE_PATTERN = /\b(\d{6,8})\b/;

function parseJsonObjectSafe(raw: string | undefined): Record<string, unknown> | undefined {
  if (raw === undefined || !raw.trimStart().startsWith('{')) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function extractChallengeField(errors: readonly RawGraphError[], key: string): string | undefined {
  for (const err of errors) {
    const fromDesc = parseJsonObjectSafe(err.description);
    const valDesc = fromDesc !== undefined ? readString(fromDesc, key) : undefined;
    if (valDesc !== undefined) return valDesc;
    const fromMsg = parseJsonObjectSafe(err.message);
    const valMsg = fromMsg !== undefined ? readString(fromMsg, key) : undefined;
    if (valMsg !== undefined) return valMsg;
  }
  return undefined;
}

function twoFactorBaseInput(actorId: string): Record<string, unknown> {
  return {
    client_mutation_id: createClientMutationId(),
    actor_id: actorId,
    account_id: actorId,
    account_type: 'PRIMARY',
  };
}

/** Re-authenticates the active account with password prior to sensitive account changes. */
export async function reauthenticatePassword(
  ctx: DomainContext,
  password: string,
  options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'account.reauthPassword',
    {
      input: {
        account_id: actorId,
        account_type: 'PRIMARY',
        category_name: null,
        password: { sensitive_string_value: requireNonEmpty(password, 'password') },
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(options),
  );
  const ok =
    readPath(res.data, ['is_reauth_successful']) === true ||
    readPath(res.raw.mergedData, ['password_reauth.is_reauth_successful']) === true;
  return { success: ok, data: res.data, raw: res.raw };
}

/** Queries available two-step verification methods for an `encryptedContext` challenge. */
export async function getTwoStepVerificationOptions(
  ctx: DomainContext,
  encryptedContext: string,
  options?: DomainCallOptions,
): Promise<TwoStepChallengeInfo> {
  const cleanContext = requireNonEmpty(encryptedContext, 'encryptedContext');
  const res = await ctx.executor.execute<unknown>(
    'account.twoStepRoot',
    {
      doesRequireTwoFacData: true,
      encryptedContext: cleanContext,
      isLoginChallenges: false,
      isPreAuthentication: false,
    },
    toExecuteOptions(options),
  );
  const methodNode =
    readPath(res.raw.mergedData, ['two_factor_default_method.method']) ??
    readPath(res.data, ['method']) ??
    res.data;
  const rec = isRecord(methodNode) ? methodNode : {};
  const maskedContact = readString(rec, 'method_representation');
  return {
    method: readString(rec, 'method') ?? null,
    ...(maskedContact !== undefined ? { maskedContact } : {}),
    encryptedContext: cleanContext,
    raw: res.data,
  };
}

async function resolveEmailVerificationCode(
  ctx: DomainContext,
  encryptedContext: string,
  maskedContact: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  if (ctx.mailInbox === undefined) return undefined;
  const sendRes = await ctx.executor.execute<unknown>(
    'account.twoStepSendCode',
    { encryptedContext, challenge: 'EMAIL', maskedContactPoint: maskedContact },
    signal !== undefined ? { signal } : undefined,
  );
  const sent =
    readPath(sendRes.data, ['is_success']) === true ||
    readPath(sendRes.raw.mergedData, ['two_step_send_notification.is_success']) === true;
  if (!sent) return undefined;
  const msg = await ctx.mailInbox.waitForMessage({
    timeoutMs,
    ...(signal !== undefined ? { signal } : {}),
  });
  return msg !== null ? CODE_PATTERN.exec(`${msg.subject} ${msg.body}`)?.[1] : undefined;
}

/** Completes a two-step security challenge via `MailInbox` or local TOTP verification. */
export async function verifyTwoStepChallenge(
  ctx: DomainContext,
  challenge: TwoStepChallengeInfo,
  options?: DomainCallOptions & { readonly twoFactorSecret?: string; readonly codeTimeoutMs?: number },
): Promise<boolean> {
  const encryptedContext = challenge.encryptedContext;
  if (!encryptedContext) return false;
  const method = (challenge.method ?? '').toUpperCase();
  let code: string | undefined;
  if (method === 'EMAIL' && challenge.maskedContact) {
    code = await resolveEmailVerificationCode(
      ctx,
      encryptedContext,
      challenge.maskedContact,
      options?.codeTimeoutMs ?? DEFAULT_CODE_TIMEOUT_MS,
      options?.signal,
    );
  } else if (method === 'TOTP' && options?.twoFactorSecret) {
    code = generateTotp(options.twoFactorSecret);
  }
  if (!code) return false;
  const validateRes = await ctx.executor.execute<unknown>(
    'account.twoStepValidateCode',
    {
      code: { sensitive_string_value: code },
      method,
      flow: 'SECURED_ACTION',
      encryptedContext,
      maskedContactPoint: challenge.maskedContact ?? '',
      next_uri: null,
    },
    toExecuteOptions(options),
  );
  return (
    readPath(validateRes.data, ['is_code_valid']) === true ||
    readPath(validateRes.raw.mergedData, ['two_factor_validate_code.is_code_valid']) === true
  );
}

/** Checks whether the account is currently blocked from changing security settings. */
export async function isSecurityChangeBlocked(
  ctx: DomainContext,
  options?: DomainCallOptions,
): Promise<boolean> {
  const actorId = resolveActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'account.twoFactorSettingsDialog',
    { account_id: actorId, account_type: 'PRIMARY', interface: 'WEB' },
    toExecuteOptions(options, { allowErrorFrames: true }),
  );
  return extractChallengeField(res.raw.errors, 'challenge_type') === 'block';
}

/** Changes account password, automatically completing an email 2-step challenge when prompted. */
export async function changePassword(
  ctx: DomainContext,
  options: ChangePasswordOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const oldPass = requireNonEmpty(options.oldPassword, 'oldPassword');
  const newPass = requireNonEmpty(options.newPassword, 'newPassword');
  await ctx.executor.execute<unknown>(
    'account.checkSensitiveActionChallenge',
    {
      sensitive_action: 'PASSWORD_CHANGE',
      client_mutation_id: createClientMutationId(),
      sensitive_action_params: null,
    },
    toExecuteOptions(options, { allowErrorFrames: true }),
  );
  const dispatchChange = () =>
    ctx.executor.execute<unknown>(
      'account.changePassword',
      {
        input: {
          confirm_password: newPass,
          new_password: newPass,
          old_password: oldPass,
          allow_unchanged: false,
          source: 'SECURITY_CHECKUP',
          actor_id: actorId,
          client_mutation_id: createClientMutationId(),
        },
      },
      toExecuteOptions(options, { allowErrorFrames: true }),
    );
  let res = await dispatchChange();
  const encryptedContext = extractChallengeField(res.raw.errors, 'encrypted_context');
  if (encryptedContext !== undefined && res.raw.errors.length > 0) {
    const challenge = await getTwoStepVerificationOptions(ctx, encryptedContext, options);
    const verified = await verifyTwoStepChallenge(ctx, challenge, options);
    if (!verified) return { success: false, data: res.data, raw: res.raw };
    res = await dispatchChange();
  }
  const changed =
    readPath(res.raw.mergedData, ['password_change']) ??
    (res.raw.errors.length === 0 ? res.data : undefined);
  return { success: changed !== undefined && res.raw.errors.length === 0, data: changed, raw: res.raw };
}

/** Lists active device sessions registered on the account. */
export async function listDeviceSessions(
  ctx: DomainContext,
  options?: DomainCallOptions,
): Promise<DeviceSession[]> {
  const actorId = resolveActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'account.listDevices',
    { account_id: actorId, account_type: 'PRIMARY', interface: 'WEB' },
    toExecuteOptions(options),
  );
  const rawList = Array.isArray(res.data)
    ? res.data
    : readPath(res.raw.mergedData, ['fxcal_settings.node.sessions_data_v2']);
  if (!Array.isArray(rawList)) return [];
  const sessions: DeviceSession[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) continue;
    const id = readString(item, 'id');
    if (id === undefined) continue;
    const name = readString(item, 'name') ?? readString(item, 'device_name');
    const location = readString(item, 'location');
    sessions.push({
      id,
      ...(name !== undefined ? { name } : {}),
      ...(location !== undefined ? { location } : {}),
      ...(typeof item['is_current'] === 'boolean' ? { active: item['is_current'] } : {}),
      raw: item,
    });
  }
  return sessions;
}

/** Logs out the supplied device session IDs (or all listed sessions when omitted). */
export async function logoutDevices(
  ctx: DomainContext,
  sessionIds?: readonly string[],
  options?: DomainCallOptions & { readonly logoutAll?: boolean },
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const targets =
    sessionIds !== undefined
      ? [...sessionIds]
      : (await listDeviceSessions(ctx, options)).map((s) => s.id);
  const res = await ctx.executor.execute<unknown>(
    'account.logoutDevices',
    {
      input: {
        ...twoFactorBaseInput(actorId),
        mutate_params: { logout_all: options?.logoutAll ?? false, session_ids: targets },
        fdid: 'device_id_token',
      },
    },
    toExecuteOptions(options),
  );
  const ok =
    readPath(res.raw.mergedData, ['fxcal_settings_logout_session']) !== undefined ||
    res.data !== undefined;
  return { success: ok, data: res.data, raw: res.raw };
}

async function resolveTwoFactorChallengeIfRequired(
  ctx: DomainContext,
  errors: readonly RawGraphError[],
  options?: DomainCallOptions & { readonly codeTimeoutMs?: number },
): Promise<boolean> {
  const encryptedContext = extractChallengeField(errors, 'encrypted_context');
  if (encryptedContext === undefined) return true;
  const challenge = await getTwoStepVerificationOptions(ctx, encryptedContext, options);
  return verifyTwoStepChallenge(ctx, challenge, options);
}

/** Generates and enables a new 2FA TOTP secret using local RFC 6238 code calculation. */
export async function rotateTwoFactorSecret(
  ctx: DomainContext,
  options?: DomainCallOptions & { readonly force?: boolean; readonly codeTimeoutMs?: number },
): Promise<TwoFactorRotationResult> {
  const actorId = resolveActorId(ctx, options);
  const selectRes = await ctx.executor.execute<unknown>(
    'account.twoFactorSelectMethod',
    { account_id: actorId, account_type: 'PRIMARY', interface: 'WEB' },
    toExecuteOptions(options, { allowErrorFrames: true }),
  );
  if (!(await resolveTwoFactorChallengeIfRequired(ctx, selectRes.raw.errors, options))) {
    return { success: false, reason: 'two_step_verification_failed' };
  }

  const statusRes = await ctx.executor.execute<unknown>(
    'account.twoFactorStatus',
    { account_id: actorId, account_type: 'PRIMARY', interface: 'WEB' },
    toExecuteOptions(options),
  );
  const seeds =
    readPath(statusRes.raw.mergedData, ['fxcal_settings.node.two_factor_data_v2.totp_seeds']) ??
    readPath(statusRes.data, ['totp_seeds']);
  if (Array.isArray(seeds) && seeds.length > 0 && options?.force !== true) {
    return { success: false, reason: 'already_enabled' };
  }

  const genRes = await ctx.executor.execute<unknown>(
    'account.twoFactorGenerateTotp',
    {
      input: {
        ...twoFactorBaseInput(actorId),
        device_id: 'device_id_token',
        fdid: 'device_id_token',
      },
    },
    toExecuteOptions(options),
  );
  const rawSecret =
    readPath(genRes.data, ['key_text']) ??
    readPath(genRes.raw.mergedData, ['two_factor_generate_totp_key.totp_key.key_text']);
  const secret = typeof rawSecret === 'string' ? rawSecret.replace(/\s+/g, '').toUpperCase() : '';
  if (secret.length === 0) return { success: false, reason: 'failed_to_generate_totp_secret' };

  const enableRes = await ctx.executor.execute<unknown>(
    'account.twoFactorEnableTotp',
    {
      input: {
        ...twoFactorBaseInput(actorId),
        verification_code: generateTotp(secret),
        device_id: 'device_id_token',
        fdid: 'device_id_token',
      },
    },
    toExecuteOptions(options),
  );
  const enabled =
    readPath(enableRes.data, ['success']) === true ||
    readPath(enableRes.raw.mergedData, ['two_factor_enable_totp.success']) === true;
  return enabled
    ? { success: true, secret }
    : { success: false, secret, reason: 'totp_verification_rejected' };
}

/** Toggles a boolean privacy node setting via `account.updatePrivacyToggle`. */
export async function updatePrivacyToggle(
  ctx: DomainContext,
  nodeId: string,
  value: boolean,
  options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'account.updatePrivacyToggle',
    {
      input: {
        client_mutation_id: createClientMutationId(),
        actor_id: actorId,
        entry_point: 'SETTINGS',
        node_id: requireNonEmpty(nodeId, 'nodeId'),
        value,
      },
    },
    toExecuteOptions(options),
  );
  return { success: res.data !== undefined, data: res.data, raw: res.raw };
}

/** Updates a structured account privacy setting via `account.updatePrivacySetting`. */
export async function updatePrivacySetting(
  ctx: DomainContext,
  options: ChangePrivacyOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const cleanScope = requireNonEmpty(options.scope, 'scope');
  const rawWrite =
    options.contextMode === 'cascade'
      ? `privacy_scope_renderer:{"id":${cleanScope},"casc": true }`
      : `privacy_scope_renderer:{"id":${cleanScope},"psd_context":{"entry_point":"SETTINGS"}}`;
  const res = await ctx.executor.execute<unknown>(
    'account.updatePrivacySetting',
    {
      input: {
        privacy_mutation_id: null,
        privacy_mutation_token: null,
        privacy_row_input: {
          allow: [],
          base_state: requireNonEmpty(options.state, 'state'),
          deny: [],
          tag_expansion_state: 'UNSPECIFIED',
        },
        privacy_selector_callsite_context_input: {
          usf_node_id: requireNonEmpty(options.type, 'type'),
        },
        privacy_write_id: Buffer.from(rawWrite, 'utf8').toString('base64'),
        render_location: 'USF_SETTING',
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      privacySelectorRenderLocation: 'USF_SETTING',
      scale: 1,
      storyRenderLocation: null,
      tags: null,
    },
    toExecuteOptions(options),
  );
  const success =
    readPath(res.raw.mergedData, ['privacy_selector_save']) !== undefined || res.data !== undefined;
  return { success, data: res.data, raw: res.raw };
}

/** Updates visibility privacy for a single post or story via `account.updatePostPrivacy`. */
export async function updatePostPrivacy(
  ctx: DomainContext,
  storyId: string,
  state: PrivacyState,
  options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const privacyWriteId = Buffer.from(
    `privacy_scope_renderer:{"id":${requirePositiveId(storyId, 'storyId')}}`,
    'utf8',
  ).toString('base64');
  const res = await ctx.executor.execute<unknown>(
    'account.updatePostPrivacy',
    {
      input: {
        privacy_mutation_token: null,
        privacy_row_input: {
          allow: [],
          base_state: state,
          deny: [],
          tag_expansion_state: 'UNSPECIFIED',
        },
        privacy_write_id: privacyWriteId,
        render_location: 'STORY_MENU',
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      privacySelectorRenderLocation: 'STORY_MENU',
      scale: 1,
      storyRenderLocation: null,
      tags: null,
    },
    toExecuteOptions(options),
  );
  if (!res.data && res.raw.errors.length > 0) {
    throw new MetaGraphError({ category: 'upstream', message: 'Failed to update post privacy' });
  }
  return { success: res.data !== undefined, data: res.data, raw: res.raw };
}
