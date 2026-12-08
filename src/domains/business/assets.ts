import type { RawGraphError } from '../../core/protocol/errors.js';
import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import type { MailInbox } from '../../core/transport/contracts.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  readPath, requireNonEmpty, requirePositiveId, sleepAbortable, toExecuteOptions, type DomainContext,
} from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { BusinessGraphClient } from './graph-client.js';
import {
  mapAssetPage, mapBusinessSummary, mapUserPagePermission, parseJsonRecord, summarizeAccountQuality,
} from './quality.js';
import { BusinessTokenStore } from './token-store.js';
import type {
  AcceptBusinessInvitationInput, AccountQualitySummary, AddBackupUserInput, AddPagesToAssetGroupInput,
  AssignPageToAgencyInput, AssignUserToAssetInput, BusinessAccountSummary, BusinessAssetPage,
  BusinessCallOptions, BusinessMutationResult, BusinessOverviewResult, ClaimPageInput,
  CreateAssetGroupInput, CreateBusinessInput, RemovePageFromBusinessInput, UserPagePermissionEntry,
} from './types.js';

/** Call options accepted by `business` asset functions, with optional injected client/token store. */
export interface BusinessAssetCallOptions extends BusinessCallOptions {
  readonly graph?: BusinessGraphClient;
  readonly tokenStore?: BusinessTokenStore;
}

const ASSET_GROUP_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;
const BUSINESS_FIELDS = 'id,name,verification_status,two_factor_type,created_time,primary_page{id,name}';
const OWNED_PAGE_FIELDS = 'id,name,picture{url},access_status,is_published,permitted_tasks';

const getGraph = (ctx: DomainContext, opts?: BusinessAssetCallOptions): BusinessGraphClient =>
  opts?.graph ?? new BusinessGraphClient(ctx, opts?.tokenStore ?? new BusinessTokenStore(ctx));

function validateIdList(ids: readonly string[], fieldName: string): string[] {
  if (ids.length === 0) {
    throw new MetaGraphError({ category: 'validation', message: `${fieldName} must not be empty` });
  }
  return ids.map((id) => requirePositiveId(id, fieldName));
}

function buildGraphParams(opts?: BusinessAssetCallOptions): Record<string, unknown> {
  return {
    ...(opts?.accessToken !== undefined ? { accessToken: opts.accessToken } : {}),
    ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts?.signal !== undefined ? { signal: opts.signal } : {}),
  };
}

function hasConfirmedPayload(data: unknown): boolean {
  if (data === undefined || data === null) return false;
  return isRecord(data) ? Object.keys(data).length > 0 && data['success'] !== false : true;
}

function toGraphResult(raw: unknown, explicitId?: string): BusinessMutationResult {
  const id = explicitId ?? (isRecord(raw) ? readString(raw, 'id') : undefined);
  return { success: hasConfirmedPayload(raw), ...(id !== undefined ? { id } : {}), raw };
}

function extractEncryptedContext(errors: readonly RawGraphError[]): string | undefined {
  for (const err of errors) {
    const desc = err.description !== undefined ? parseJsonRecord(err.description) : undefined;
    const token = desc !== undefined ? readString(desc, 'encrypted_context') : undefined;
    if (token !== undefined) return token;
  }
  return undefined;
}

async function pollMailOtp(
  inbox: MailInbox | undefined, intervalMs: number, maxPolls: number, signal?: AbortSignal,
): Promise<string> {
  if (inbox === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'MailInbox is required for email 2FA code retrieval' });
  }
  const limit = Math.max(1, Math.floor(maxPolls));
  for (let i = 0; i < limit; i += 1) {
    if (signal?.aborted) {
      throw new MetaGraphError({ category: 'aborted', message: 'Aborted while waiting for 2FA email' });
    }
    const msg = await inbox.waitForMessage({
      timeoutMs: Math.max(50, intervalMs), ...(signal !== undefined ? { signal } : {}),
    });
    const match = msg !== null ? /\b(\d{6,8})\b/.exec(`${msg.subject}\n${msg.body}`) : null;
    if (match?.[1] !== undefined) return match[1];
    if (i + 1 < limit && intervalMs > 0) await sleepAbortable(intervalMs, signal);
  }
  throw new MetaGraphError({ category: 'auth', message: 'Timed out waiting for email 2FA verification code' });
}

async function runEmailTwoFactor(
  ctx: DomainContext, businessId: string, pageId: string, encryptedContext: string,
  input: ClaimPageInput, opts?: BusinessAssetCallOptions,
): Promise<void> {
  const execOpts = toExecuteOptions(opts, { businessId });
  const rootRes = await ctx.executor.execute(
    'business.twoStepRoot',
    { doesRequireTwoFacData: true, encryptedContext, isLoginChallenges: false, isPreAuthentication: false },
    execOpts,
  );
  const rootObj = isRecord(rootRes.data)
    ? rootRes.data : readPath(rootRes.raw.mergedData, 'two_factor_login_default_method');
  const methodInfo = isRecord(rootObj) && isRecord(rootObj['method']) ? rootObj['method'] : undefined;
  const method = methodInfo !== undefined ? readString(methodInfo, 'method') : undefined;
  const maskedContactPoint = methodInfo !== undefined ? readString(methodInfo, 'method_representation') : undefined;
  if (method !== 'EMAIL' || maskedContactPoint === undefined) {
    throw new MetaGraphError({
      category: 'auth', message: `Unsupported 2FA challenge method for page ${pageId}: ${method ?? 'unknown'}`,
    });
  }
  const sendRes = await ctx.executor.execute(
    'business.twoStepSendCode', { encryptedContext, challenge: 'EMAIL', maskedContactPoint }, execOpts,
  );
  const sendObj = isRecord(sendRes.data) ? sendRes.data : readPath(sendRes.raw.mergedData, 'send_code');
  if (!isRecord(sendObj) || sendObj['is_success'] !== true) {
    throw new MetaGraphError({ category: 'auth', message: 'Failed to send 2FA verification code email' });
  }
  const code = input.verificationCode ?? await pollMailOtp(
    input.mailInbox ?? ctx.mailInbox, input.pollIntervalMs ?? 0, input.maxPolls ?? 1, opts?.signal,
  );
  const valRes = await ctx.executor.execute(
    'business.twoStepValidateCode',
    {
      code: { sensitive_string_value: code }, method: 'EMAIL', flow: 'SECURED_ACTION',
      encryptedContext, maskedContactPoint,
    },
    execOpts,
  );
  const valObj = isRecord(valRes.data) ? valRes.data : readPath(valRes.raw.mergedData, 'validate_code');
  if (!isRecord(valObj) || valObj['is_code_valid'] !== true) {
    throw new MetaGraphError({ category: 'auth', message: 'Invalid 2FA verification code' });
  }
}

async function execBmMutation(
  ctx: DomainContext, opKey: string, vars: Record<string, unknown>,
  resultId?: string, opts?: BusinessAssetCallOptions, businessId?: string,
): Promise<BusinessMutationResult> {
  const execOpts = toExecuteOptions(opts, businessId !== undefined ? { businessId } : undefined);
  const res = await ctx.executor.execute(opKey, vars, execOpts);
  const data = res.data ?? res.raw.mergedData;
  return {
    success: res.raw.errors.length === 0 && hasConfirmedPayload(data),
    ...(resultId !== undefined ? { id: resultId } : {}),
    raw: data,
  };
}

const filterDisabledAssetPages = (owned: readonly BusinessAssetPage[]): BusinessAssetPage[] =>
  owned.filter(
    (page) => page.accessStatus === 'DISABLED' || (isRecord(page.raw) && page.raw['is_published'] === false),
  );

function settledOrUndefined<T>(res: PromiseSettledResult<T>): T | undefined {
  if (res.status === 'fulfilled') return res.value;
  if (res.reason instanceof MetaGraphError && res.reason.category === 'aborted') throw res.reason;
  return undefined;
}

/** Lists Business Manager accounts accessible to the authenticated user. */
export async function listBusinesses(
  ctx: DomainContext, opts?: BusinessAssetCallOptions,
): Promise<BusinessAccountSummary[]> {
  const items = await getGraph(ctx, opts).getAll('me/businesses', {
    scope: 'ads', authMode: 'query', params: { fields: BUSINESS_FIELDS }, ...buildGraphParams(opts),
  });
  return items.map((item) => mapBusinessSummary(item)).filter((v): v is BusinessAccountSummary => v !== undefined);
}

/** Fetches Graph REST details for a single Business Manager ID. */
export async function getBusinessDetail(
  ctx: DomainContext, businessId: string, opts?: BusinessAssetCallOptions,
): Promise<BusinessAccountSummary> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const raw = await getGraph(ctx, opts).get(bmId, {
    businessId: bmId, params: { fields: BUSINESS_FIELDS }, ...buildGraphParams(opts),
  });
  return mapBusinessSummary(raw, bmId) ?? { id: bmId, name: '', raw };
}

/** Fetches extended Business Manager settings info via GraphQL. */
export async function getBusinessInfo(
  ctx: DomainContext, businessId: string, opts?: BusinessAssetCallOptions,
): Promise<BusinessAccountSummary> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const res = await ctx.executor.execute(
    'business.getInfo', { businessID: bmId }, toExecuteOptions(opts, { businessId: bmId }),
  );
  const target = isRecord(res.data) ? res.data : readPath(res.raw.mergedData, 'business');
  return mapBusinessSummary(target, bmId) ?? { id: bmId, name: '', raw: res.data ?? res.raw.mergedData };
}

/** Queries Account Quality for a Business Manager account and summarizes status + 180-day deadline. */
export async function getAccountQuality(
  ctx: DomainContext, businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions,
): Promise<AccountQualitySummary> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const res = await ctx.executor.execute(
    'business.getAccountQuality', { businessID: bmId }, toExecuteOptions(opts, { businessId: bmId }),
  );
  return summarizeAccountQuality(res.data ?? res.raw.mergedData, nowMs, bmId);
}

/** Lists pages owned by a Business Manager account. */
export async function listOwnedPages(
  ctx: DomainContext, businessId: string, opts?: BusinessAssetCallOptions,
): Promise<BusinessAssetPage[]> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const items = await getGraph(ctx, opts).getAll(`${bmId}/owned_pages`, {
    businessId: bmId, params: { fields: OWNED_PAGE_FIELDS }, ...buildGraphParams(opts),
  });
  return items.map(mapAssetPage).filter((v): v is BusinessAssetPage => v !== undefined);
}

/** Lists owned pages flagged as disabled/unpublished under a Business Manager account. */
export async function listDisabledPages(
  ctx: DomainContext, businessId: string, opts?: BusinessAssetCallOptions,
): Promise<BusinessAssetPage[]> {
  return filterDisabledAssetPages(await listOwnedPages(ctx, businessId, opts));
}

/** Lists pages accessible to the user along with assigned permission tasks. */
export async function listUserPagePermissions(
  ctx: DomainContext, opts?: BusinessAssetCallOptions,
): Promise<UserPagePermissionEntry[]> {
  const items = await getGraph(ctx, opts).getAll('me/accounts', {
    scope: 'ads', authMode: 'query', params: { fields: 'id,name,category,tasks' }, ...buildGraphParams(opts),
  });
  return items.map(mapUserPagePermission).filter((v): v is UserPagePermissionEntry => v !== undefined);
}

/** Aggregates Business info, detail, owned/disabled pages, and Account Quality into one overview. */
export async function loadOverview(
  ctx: DomainContext, businessId: string, nowMs?: number, opts?: BusinessAssetCallOptions,
): Promise<BusinessOverviewResult> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const [infoRes, detailRes, ownedRes, qualityRes] = await Promise.allSettled([
    getBusinessInfo(ctx, bmId, opts), getBusinessDetail(ctx, bmId, opts),
    listOwnedPages(ctx, bmId, opts), getAccountQuality(ctx, bmId, nowMs, opts),
  ]);
  const info = settledOrUndefined(infoRes);
  const detail = settledOrUndefined(detailRes);
  const ownedPages = settledOrUndefined(ownedRes) ?? [];
  const disabledPages = filterDisabledAssetPages(ownedPages);
  const quality = settledOrUndefined(qualityRes);
  const actorId = ctx.session?.getActiveActorId();
  return {
    ...(actorId !== undefined ? { actorId } : {}), businessId: bmId,
    ...(info !== undefined ? { info } : {}), ...(detail !== undefined ? { detail } : {}),
    ownedPages, disabledPages, ...(quality !== undefined ? { quality } : {}),
    raw: { info, detail, ownedPages, disabledPages, quality },
  };
}

/** Claims a page into Business Manager via Graph REST (`api`) or Business Suite GraphQL + 2FA (`suite`). */
export async function claimPage(
  ctx: DomainContext, input: ClaimPageInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(input.businessId, 'businessId');
  const pageId = requirePositiveId(input.pageId, 'pageId');
  if (input.mode !== 'suite') {
    const raw = await getGraph(ctx, opts).post(`${bmId}/owned_pages`, {
      businessId: bmId, body: { page_id: pageId }, ...buildGraphParams(opts),
    });
    return toGraphResult(raw, pageId);
  }
  const actor = ctx.session?.getActiveActorId();
  const vars = {
    input: {
      business_id: bmId, page_id: pageId, client_mutation_id: createClientMutationId(),
      ...(actor ? { actor_id: actor } : {}),
    },
  };
  let res = await ctx.executor.execute(
    'business.claimPage', vars, toExecuteOptions(opts, { businessId: bmId, allowErrorFrames: true }),
  );
  const encryptedContext = extractEncryptedContext(res.raw.errors);
  if (encryptedContext !== undefined) {
    await runEmailTwoFactor(ctx, bmId, pageId, encryptedContext, input, opts);
    res = await ctx.executor.execute('business.claimPage', vars, toExecuteOptions(opts, { businessId: bmId }));
  }
  const data = res.data ?? res.raw.mergedData;
  return { success: res.raw.errors.length === 0 && hasConfirmedPayload(data), id: pageId, raw: data };
}

/** Claims multiple validated pages sequentially into Business Manager. */
export async function claimPages(
  ctx: DomainContext, businessId: string, pageIds: readonly string[],
  options: Omit<ClaimPageInput, 'businessId' | 'pageId'> = {}, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult[]> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const cleanPageIds = validateIdList(pageIds, 'pageId');
  const results: BusinessMutationResult[] = [];
  for (const pageId of cleanPageIds) {
    results.push(await claimPage(ctx, { ...options, businessId: bmId, pageId }, opts));
  }
  return results;
}

/** Removes a single page from Business Manager ownership. */
export async function removePage(
  ctx: DomainContext, input: RemovePageFromBusinessInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(input.businessId, 'businessId');
  const pageId = requirePositiveId(input.pageId, 'pageId');
  const raw = await getGraph(ctx, opts).delete(`${bmId}/owned_pages`, {
    businessId: bmId, body: { page_id: pageId }, ...buildGraphParams(opts),
  });
  return toGraphResult(raw, pageId);
}

/** Removes multiple validated pages sequentially from Business Manager ownership. */
export async function removePages(
  ctx: DomainContext, businessId: string, pageIds: readonly string[], opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult[]> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const cleanPageIds = validateIdList(pageIds, 'pageId');
  const results: BusinessMutationResult[] = [];
  for (const pageId of cleanPageIds) results.push(await removePage(ctx, { businessId: bmId, pageId }, opts));
  return results;
}

/** Assigns a managed page to an external agency business ID. */
export async function assignPageToAgency(
  ctx: DomainContext, input: AssignPageToAgencyInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(input.businessId, 'businessId');
  const pageId = requirePositiveId(input.pageId, 'pageId');
  const agencyId = requirePositiveId(input.agencyId, 'agencyId');
  const raw = await getGraph(ctx, opts).post(`${pageId}/agencies`, {
    businessId: bmId, body: { business: agencyId, permitted_tasks: input.permittedTasks ?? ['MANAGE'] },
    ...buildGraphParams(opts),
  });
  return toGraphResult(raw, agencyId);
}

/** Creates a Business Asset Group inside a Business Manager account. */
export async function createAssetGroup(
  ctx: DomainContext, input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(input.businessId, 'businessId');
  const raw = await getGraph(ctx, opts).post(`${bmId}/owned_business_asset_groups`, {
    businessId: bmId, body: { name: requireNonEmpty(input.name, 'name') }, ...buildGraphParams(opts),
  });
  return toGraphResult(raw);
}

/** Adds validated page IDs into an existing Business Asset Group. */
export async function addPagesToAssetGroup(
  ctx: DomainContext, input: AddPagesToAssetGroupInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const groupId = requireNonEmpty(input.assetGroupId, 'assetGroupId');
  if (!ASSET_GROUP_ID_PATTERN.test(groupId)) {
    throw new MetaGraphError({
      category: 'validation', message: 'assetGroupId must be alphanumeric, hyphen, or underscore',
    });
  }
  const cleanPageIds = validateIdList(input.pageIds, 'pageId');
  const raw = await getGraph(ctx, opts).post(`${groupId}/contained_pages`, {
    ...(opts?.businessId !== undefined ? { businessId: opts.businessId } : {}),
    body: { pages: cleanPageIds }, ...buildGraphParams(opts),
  });
  return toGraphResult(raw, groupId);
}

/** Validates all inputs upfront, creates a Business Asset Group, and attaches initial pages. */
export async function createAssetGroupWithPages(
  ctx: DomainContext, input: CreateAssetGroupInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(input.businessId, 'businessId');
  const name = requireNonEmpty(input.name, 'name');
  const cleanPageIds = input.pageIds !== undefined && input.pageIds.length > 0
    ? validateIdList(input.pageIds, 'pageId') : [];
  const created = await createAssetGroup(ctx, { businessId: bmId, name }, opts);
  if (!created.success || created.id === undefined || cleanPageIds.length === 0) return created;
  const attachRes = await addPagesToAssetGroup(
    ctx, { assetGroupId: created.id, pageIds: cleanPageIds }, { ...opts, businessId: bmId },
  );
  return { ...created, success: attachRes.success, raw: { created: created.raw, attached: attachRes.raw } };
}

/** Assigns a Business Manager user to an asset with explicit task permissions via GraphQL. */
export async function assignUserToAsset(
  ctx: DomainContext, input: AssignUserToAssetInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(input.businessId, 'businessId');
  const userId = requirePositiveId(input.userId, 'userId');
  const assetId = requirePositiveId(input.assetId, 'assetId');
  const vars = {
    input: {
      business_id: bmId, user_id: userId, asset_id: assetId,
      tasks: input.tasks ?? ['MANAGE'], client_mutation_id: createClientMutationId(),
    },
  };
  return execBmMutation(ctx, 'business.assignUserToAsset', vars, assetId, opts, bmId);
}

/** Reactivates a disabled profile or asset from Business Manager. */
export async function reactivateProfile(
  ctx: DomainContext, profileId: string, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const id = requirePositiveId(profileId, 'profileId');
  return execBmMutation(ctx, 'business.reactivateProfile', { profile_id: id }, id, opts);
}

/** Renames an existing Business Manager account via Graph REST. */
export async function renameBusiness(
  ctx: DomainContext, businessId: string, newName: string, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(businessId, 'businessId');
  const raw = await getGraph(ctx, opts).post(bmId, {
    businessId: bmId, body: { name: requireNonEmpty(newName, 'newName') }, ...buildGraphParams(opts),
  });
  return toGraphResult(raw, bmId);
}

/** Invites a backup business admin by email, falling back to `adsGraph` if primary fails. */
export async function addBackupUser(
  ctx: DomainContext, input: AddBackupUserInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const bmId = requirePositiveId(input.businessId, 'businessId');
  const email = requireNonEmpty(input.email, 'email');
  if (!email.includes('@')) {
    throw new MetaGraphError({ category: 'validation', message: 'email must contain @' });
  }
  const graph = getGraph(ctx, opts);
  const body = { email, role: input.role ?? 'ADMIN' };
  try {
    const raw = await graph.post(`${bmId}/business_users`, { businessId: bmId, body, ...buildGraphParams(opts) });
    return toGraphResult(raw);
  } catch (error: unknown) {
    if (input.useAdsFallback === false || (error instanceof MetaGraphError && error.category === 'aborted')) {
      throw error;
    }
    const raw = await graph.post(`${bmId}/business_users`, {
      origin: 'adsGraph', scope: 'ads', authMode: 'query', body, ...buildGraphParams(opts),
    });
    return toGraphResult(raw);
  }
}

/** Creates a new Business Manager account via the web/business form endpoint. */
export async function createBusinessAccount(
  ctx: DomainContext, input: CreateBusinessInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const name = requireNonEmpty(input.name, 'name');
  const firstName = requireNonEmpty(input.firstName, 'firstName');
  const lastName = requireNonEmpty(input.lastName, 'lastName');
  const email = requireNonEmpty(input.email, 'email');
  if (ctx.http === undefined || ctx.session === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'http transport and session store are required' });
  }
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const sCtx = await ctx.session.ensureContext({
    channel: 'business', ...(opts?.signal !== undefined ? { signal: opts.signal } : {}),
  });
  const params = new URLSearchParams({
    name, first_name: firstName, last_name: lastName, email,
    ...(input.vertical !== undefined ? { vertical: input.vertical } : {}),
    [profile.formKeys.csrfToken]: sCtx.tokens.csrfToken ?? '',
    [profile.formKeys.lsdToken]: sCtx.tokens.lsdToken ?? '',
  });
  const cookieHeader = await ctx.session.getCookieHeader();
  const rawRes = await ctx.http.requestRaw({
    method: 'POST', url: `${profile.origins.business}${profile.paths.businessCreate}`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookieHeader ? { Cookie: cookieHeader } : {}) },
    body: params.toString(),
    ...(opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts?.signal !== undefined ? { signal: opts.signal } : {}),
  });
  const bodyStr = typeof rawRes.body === 'string' ? rawRes.body : JSON.stringify(rawRes.body ?? '');
  const cleaned = bodyStr.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;/, '').trim();
  const parsed = parseJsonRecord(cleaned) ?? { raw: cleaned };
  const id = /business_id=(\d+)/.exec(cleaned)?.[1] ?? readString(parsed, 'business_id') ?? readString(parsed, 'id');
  return { success: id !== undefined, ...(id !== undefined ? { id } : {}), raw: parsed };
}

function resolveInvitationToken(ctx: DomainContext, rawInput: string): string {
  const raw = requireNonEmpty(rawInput, 'tokenOrUrl');
  if (/^[A-Za-z0-9_-]{20,}$/.test(raw)) return raw;
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid business invitation token or URL' });
  }
  const allowed = new Set([new URL(profile.origins.business).origin, new URL(profile.origins.web).origin]);
  const token = allowed.has(parsed.origin) ? (parsed.searchParams.get('token')?.trim() ?? '') : '';
  if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) {
    throw new MetaGraphError({ category: 'validation', message: 'Untrusted host or invalid invitation token' });
  }
  return token;
}

/** Validates an invitation token/URL against trusted `WireProfile` origins and accepts the BM invitation. */
export async function acceptInvitation(
  ctx: DomainContext, input: AcceptBusinessInvitationInput, opts?: BusinessAssetCallOptions,
): Promise<BusinessMutationResult> {
  const token = resolveInvitationToken(ctx, input.tokenOrUrl);
  const vars = {
    input: {
      invitation_token: token, client_mutation_id: createClientMutationId(),
      ...(input.userId !== undefined ? { user_id: requirePositiveId(input.userId, 'userId') } : {}),
      ...(input.password !== undefined ? { password: input.password } : {}),
    },
  };
  return execBmMutation(ctx, 'business.acceptInvitation', vars, undefined, opts);
}
