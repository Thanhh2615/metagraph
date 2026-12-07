import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import type { RawGraphError } from '../../core/protocol/errors.js';
import type { MailInbox } from '../../core/transport/contracts.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  extractConnection,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  sleepAbortable,
  toExecuteOptions,
  type DomainCallOptions,
  type DomainContext,
} from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import type {
  InvitePageAdminInput,
  PageAdminEntry,
  PageAdminInviteEntry,
  PageAdminInviteResult,
  PageMutationResult,
  RemovePageAdminInput,
  RespondPageAdminInviteInput,
} from './types.js';

function mapAdminEntry(node: unknown): PageAdminEntry | undefined {
  if (!isRecord(node)) return undefined;
  const adminProfile = isRecord(node['admin_profile']) ? node['admin_profile'] : node;
  const id = readString(adminProfile, 'id') ?? readString(node, 'id');
  if (id === undefined) return undefined;
  const name = readString(adminProfile, 'name') ?? readString(node, 'name');
  const role = readString(node, 'admin_type') ?? readString(node, 'role');
  const rawPerms = node['permissions'];
  const permissions = Array.isArray(rawPerms)
    ? rawPerms.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(role !== undefined ? { role } : {}),
    permissions,
    raw: node,
  };
}

function mapAdminInvite(node: unknown): PageAdminInviteEntry | undefined {
  if (!isRecord(node)) return undefined;
  const inviteId = readString(node, 'profile_admin_invite_id') ?? readString(node, 'id');
  if (inviteId === undefined) return undefined;
  const target = isRecord(node['target_profile_for_admin_invite'])
    ? node['target_profile_for_admin_invite']
    : undefined;
  const pageId = target !== undefined ? readString(target, 'id') : undefined;
  const pageName = target !== undefined ? readString(target, 'name') : undefined;
  const inviter = isRecord(node['inviter']) ? node['inviter'] : undefined;
  const inviterName = inviter !== undefined ? readString(inviter, 'name') : undefined;
  return {
    inviteId,
    ...(pageId !== undefined ? { pageId } : {}),
    ...(pageName !== undefined ? { pageName } : {}),
    ...(inviterName !== undefined ? { inviterName } : {}),
    raw: node,
  };
}

function formatPasswordEnvelope(ctx: DomainContext, password: string): string {
  const prefix = (ctx.profile ?? DEFAULT_WIRE_PROFILE).formKeys.passwordPrefix;
  if (password.startsWith(`${prefix}:`)) return password;
  const timestamp = Math.floor(Date.now() / 1000);
  return `${prefix}:0:${timestamp}:${password}`;
}

function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function extractEncryptedContextFromErrors(errors: readonly RawGraphError[]): string | undefined {
  for (const err of errors) {
    if (err.description === undefined) continue;
    const parsed = parseJsonObject(err.description);
    const encryptedContext = parsed !== undefined ? readString(parsed, 'encrypted_context') : undefined;
    if (encryptedContext !== undefined) return encryptedContext;
  }
  return undefined;
}

async function markAdminReauthed(
  ctx: DomainContext,
  pageId: string,
  password: string,
  callOpts?: DomainCallOptions,
): Promise<{ readonly ok: boolean; readonly raw: unknown }> {
  const res = await ctx.executor.execute(
    'pages.markAdminReauthed',
    {
      input: {
        password: { sensitive_string_value: formatPasswordEnvelope(ctx, password) },
        actor_id: pageId,
        client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(callOpts),
  );
  const block = isRecord(res.data)
    ? res.data
    : readPath(res.raw.mergedData, 'admin_management_mark_reauthed');
  const ok = isRecord(block) && block['reauth_is_successful'] === true;
  return { ok, raw: res.data ?? res.raw.mergedData };
}

function extractOtpDigits(text: string): string | undefined {
  const match = /\b(\d{6,8})\b/.exec(text);
  return match?.[1];
}

async function pollEmailOtpCode(
  inbox: MailInbox,
  pollIntervalMs: number,
  maxPolls: number,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const limit = Math.max(1, Math.floor(maxPolls));
  for (let attempt = 0; attempt < limit; attempt += 1) {
    if (signal?.aborted) return undefined;
    const message = await inbox.waitForMessage({
      timeoutMs: Math.max(50, pollIntervalMs),
      ...(signal !== undefined ? { signal } : {}),
    });
    const code = message !== null ? extractOtpDigits(`${message.subject}\n${message.body}`) : undefined;
    if (code !== undefined) return code;
    if (attempt + 1 < limit && pollIntervalMs > 0) {
      await sleepAbortable(pollIntervalMs, signal);
    }
  }
  return undefined;
}

/** Lists current administrators and permission roles configured on a page. */
export async function getAdminPermissions(
  ctx: DomainContext,
  pageId?: string,
  callOpts?: DomainCallOptions,
): Promise<PageAdminEntry[]> {
  const cleanId = pageId !== undefined ? requirePositiveId(pageId, 'pageId') : undefined;
  const res = await ctx.executor.execute(
    'pages.getAdminPermissions',
    { scale: 1, ...(cleanId !== undefined ? { id: cleanId } : {}) },
    toExecuteOptions(callOpts),
  );
  const fromMerged = extractConnection(
    res.raw.mergedData,
    ['viewer.actor.core_app_admins_for_additional_profile', 'core_app_admins_for_additional_profile'],
    mapAdminEntry,
  );
  if (fromMerged.items.length > 0) return fromMerged.items;
  return isRecord(res.data)
    ? extractConnection({ root: res.data }, ['root'], mapAdminEntry).items
    : [];
}

/** Lists pending page admin invitations for the active or specified user. */
export async function listAdminInvites(
  ctx: DomainContext,
  userId?: string,
  callOpts?: DomainCallOptions,
): Promise<PageAdminInviteEntry[]> {
  const resolvedId = userId !== undefined ? requirePositiveId(userId, 'userId') : ctx.session?.getActiveActorId();
  const res = await ctx.executor.execute(
    'pages.listAdminInvites',
    resolvedId !== undefined ? { id: resolvedId } : {},
    toExecuteOptions(callOpts),
  );
  const rawList = Array.isArray(res.data)
    ? res.data
    : readPath(res.raw.mergedData, ['user.profile_admin_invites', 'profile_admin_invites']);
  if (!Array.isArray(rawList)) return [];
  const items: PageAdminInviteEntry[] = [];
  for (const item of rawList) {
    const mapped = mapAdminInvite(item);
    if (mapped !== undefined) items.push(mapped);
  }
  return items;
}

/** Checks password re-auth and invites a user as a full or partial page administrator. */
export async function inviteAdmin(
  ctx: DomainContext,
  input: InvitePageAdminInput,
  callOpts?: DomainCallOptions,
): Promise<PageAdminInviteResult> {
  const pageId = requirePositiveId(input.pageId, 'pageId');
  const targetUserId = requirePositiveId(input.targetUserId, 'targetUserId');
  const password = requireNonEmpty(input.password, 'password');

  const stepRes = await ctx.executor.execute('pages.checkInvitePasswordStep', {}, toExecuteOptions(callOpts));
  const viewer = isRecord(stepRes.data) ? stepRes.data : readPath(stepRes.raw.mergedData, 'viewer');
  const skipReauth = isRecord(viewer) && viewer['is_fwa_user'] === true;

  if (!skipReauth) {
    const reauth = await markAdminReauthed(ctx, pageId, password, callOpts);
    if (!reauth.ok) {
      return { invited: false, twoFactorRequired: false, raw: reauth.raw };
    }
  }

  const inviteRes = await ctx.executor.execute(
    'pages.inviteAdmin',
    {
      input: {
        additional_profile_id: pageId,
        admin_id: targetUserId,
        grant_full_control: input.roleType !== 'PARTIAL_ACCESS',
        actor_id: pageId,
        client_mutation_id: createClientMutationId(),
        ...(input.permissions !== undefined ? { permissions: input.permissions } : {}),
        ...(input.twoFactorCode !== undefined ? { two_factor_code: input.twoFactorCode } : {}),
      },
      scale: 1,
    },
    toExecuteOptions(callOpts, { allowErrorFrames: true }),
  );
  const encryptedContext = extractEncryptedContextFromErrors(inviteRes.raw.errors);
  if (encryptedContext !== undefined) {
    return { invited: false, twoFactorRequired: true, encryptedContext, raw: inviteRes.raw };
  }
  const inviteData = inviteRes.data ?? readPath(inviteRes.raw.mergedData, 'profile_plus_core_admin_invite');
  const invited = inviteRes.raw.errors.length === 0 && hasConfirmedResult(inviteData);
  return { invited, twoFactorRequired: false, raw: inviteData ?? inviteRes.raw };
}

function hasConfirmedResult(data: unknown): boolean {
  if (data === undefined || data === null) return false;
  return isRecord(data) ? Object.keys(data).length > 0 && data['success'] !== false : true;
}

/** Accepts or declines a pending page administration invitation. */
export async function respondAdminInvite(
  ctx: DomainContext,
  input: RespondPageAdminInviteInput,
  callOpts?: DomainCallOptions,
): Promise<PageMutationResult> {
  const inviteId = requireNonEmpty(input.inviteId, 'inviteId');
  const pageId = input.pageId !== undefined ? requirePositiveId(input.pageId, 'pageId') : undefined;
  const actorId = callOpts?.expectedActorId ?? callOpts?.actorId ?? ctx.session?.getActiveActorId();
  const res = await ctx.executor.execute(
    'pages.respondAdminInvite',
    {
      input: {
        client_mutation_id: createClientMutationId(),
        is_accept: input.accept,
        profile_admin_invite_id: inviteId,
        ...(actorId !== undefined ? { actor_id: actorId } : {}),
        ...(pageId !== undefined ? { user_id: pageId } : {}),
      },
      scale: 1,
    },
    toExecuteOptions(callOpts),
  );
  const data = res.data ?? res.raw.mergedData;
  return { success: res.raw.errors.length === 0 && hasConfirmedResult(data), id: inviteId, raw: data };
}

/** Re-authenticates, optionally collects an email OTP challenge, and removes a page admin. */
export async function removeAdmin(
  ctx: DomainContext,
  input: RemovePageAdminInput,
  callOpts?: DomainCallOptions,
): Promise<PageMutationResult> {
  const pageId = requirePositiveId(input.pageId, 'pageId');
  const adminId = requirePositiveId(input.adminId, 'adminId');
  const password = requireNonEmpty(input.password, 'password');

  const reauth = await markAdminReauthed(ctx, pageId, password, callOpts);
  if (!reauth.ok) {
    return { success: false, id: adminId, raw: reauth.raw };
  }

  let resolvedOtp = input.otpCode;
  if (resolvedOtp === undefined && input.pollEmailOtp === true && ctx.mailInbox !== undefined) {
    resolvedOtp = await pollEmailOtpCode(
      ctx.mailInbox,
      input.pollIntervalMs ?? 0,
      input.maxPolls ?? 1,
      callOpts?.signal,
    );
  }

  const res = await ctx.executor.execute(
    'pages.removeAdmin',
    {
      input: {
        additional_profile_id: pageId,
        admin_id: adminId,
        grant_full_control: false,
        actor_id: pageId,
        client_mutation_id: createClientMutationId(),
        ...(resolvedOtp !== undefined ? { otp_code: resolvedOtp } : {}),
      },
      scale: 1,
    },
    toExecuteOptions(callOpts, { allowErrorFrames: true }),
  );
  const data = res.data ?? readPath(res.raw.mergedData, 'remove_core_app_admin');
  return { success: res.raw.errors.length === 0 && hasConfirmedResult(data), id: adminId, raw: data ?? res.raw };
}
