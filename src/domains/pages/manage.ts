import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import { computeJazoest } from '../../core/session/token-extractor.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import { readPath, requireNonEmpty, requirePositiveId, resolveOptionalActorId, toExecuteOptions, type DomainCallOptions, type DomainContext } from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { switchActor } from '../account/actor-switch.js';
import type {
  ChangePageNameInput, ChangePageNameResult, CreatePageInput, CreatePageResult, DeletePageInput, PageAddressInput,
  PageCountryRestrictionInput, PageCustomCtaInput, PageMutationResult, PagePhoneInput, PageSettingInput, SwitchActorResult, SwitchToPageOptions,
} from './types.js';

function encodeToken(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

function buildSectionTokens(pageId: string, suffix: string): { readonly collectionToken: string; readonly sectionToken: string } {
  return {
    collectionToken: encodeToken(`app_collection:${pageId}:2327158227:${suffix}`),
    sectionToken: encodeToken(`app_section:${pageId}:2327158227`),
  };
}

function resolveActorId(ctx: DomainContext, explicitId?: string): string | undefined {
  return explicitId !== undefined ? requirePositiveId(explicitId, 'pageId') : resolveOptionalActorId(ctx);
}

function parseJsonSafe(rawText: string): unknown {
  const cleaned = rawText.replace(/^\s*for\s*\(\s*;\s*;\s*\)\s*;/, '').trim();
  try {
    return JSON.parse(cleaned.split('\n')[0] ?? '');
  } catch {
    return undefined;
  }
}

function parseRedirectSearchToken(targetUrl: string): string | undefined {
  try {
    const ctxToken = new URL(targetUrl, 'https://example.invalid').searchParams.get('encrypted_context');
    return ctxToken !== null && ctxToken.length > 0 ? ctxToken : undefined;
  } catch {
    return undefined;
  }
}

function readRedirectParam(reqs: unknown): string | undefined {
  if (!Array.isArray(reqs)) return undefined;
  for (const entry of reqs) {
    if (!Array.isArray(entry) || entry[0] !== 'ServerRedirect' || !Array.isArray(entry[3])) continue;
    const targetUrl = typeof entry[3][0] === 'string' ? entry[3][0] : undefined;
    if (targetUrl === undefined) continue;
    const ctxToken = parseRedirectSearchToken(targetUrl);
    if (ctxToken !== undefined) return ctxToken;
  }
  return undefined;
}

function extractRedirectContext(rawObj: Record<string, unknown>): string | undefined {
  const fromRedirect = readRedirectParam(readPath(rawObj, 'jsmods.require'));
  if (fromRedirect !== undefined) return fromRedirect;
  const firstErr = Array.isArray(rawObj['errors']) && isRecord(rawObj['errors'][0]) ? rawObj['errors'][0] : undefined;
  const desc = firstErr !== undefined ? readString(firstErr, 'description') : undefined;
  if (desc === undefined) return undefined;
  const parsedDesc = parseJsonSafe(desc);
  return isRecord(parsedDesc) ? readString(parsedDesc, 'encrypted_context') : undefined;
}

function hasServerRedirect(rawObj: Record<string, unknown>): boolean {
  const reqs = readPath(rawObj, 'jsmods.require');
  return Array.isArray(reqs) && reqs.some((entry) => Array.isArray(entry) && entry[0] === 'ServerRedirect');
}

function buildChangeNameResult(raw: unknown, httpStatus: number): ChangePageNameResult {
  if (!isRecord(raw)) return { success: false, twoFactorRequired: false, message: 'Invalid response payload', raw };
  const encryptedContext = extractRedirectContext(raw);
  if (encryptedContext !== undefined) return { success: false, twoFactorRequired: true, encryptedContext, raw };
  const errMsg = readString(raw, 'errorDescription') ?? readString(raw, 'errorSummary');
  const hasErrors = httpStatus >= 400 || Boolean(raw['error']) || errMsg !== undefined || (Array.isArray(raw['errors']) && raw['errors'].length > 0);
  if (hasErrors || hasServerRedirect(raw)) {
    return { success: false, twoFactorRequired: false, message: errMsg ?? (hasErrors ? `Request failed with status ${httpStatus}` : 'Redirected without verification context'), raw };
  }
  if (Object.keys(raw).length === 0) return { success: false, twoFactorRequired: false, message: 'Empty response payload', raw };
  return { success: true, twoFactorRequired: false, raw };
}

function readReauthOk(data: unknown, mergedData: Record<string, unknown>): boolean {
  const candidates = [data, readPath(mergedData, ['reauth', 'password_reauth_for_account_deletion'])];
  return candidates.some((c) => isRecord(c) && c['reauth_is_successful'] === true);
}

function hasNonEmptyData(data: unknown): boolean {
  if (data === undefined || data === null) return false;
  return isRecord(data) ? Object.keys(data).length > 0 && data['success'] !== false : true;
}

async function execPageMutation(
  ctx: DomainContext,
  operationKey: string,
  resultId: string,
  variables: Record<string, unknown>,
  callOpts?: DomainCallOptions,
): Promise<PageMutationResult> {
  const res = await ctx.executor.execute(operationKey, variables, toExecuteOptions(callOpts));
  const data = res.data ?? res.raw.mergedData;
  return { success: res.raw.errors.length === 0 && hasNonEmptyData(data), id: resultId, raw: data };
}

/** Creates a new page profile and returns created IDs when available. */
export async function createPage(ctx: DomainContext, input: CreatePageInput, callOpts?: DomainCallOptions): Promise<CreatePageResult> {
  const name = requireNonEmpty(input.name, 'name');
  const actorId = resolveActorId(ctx, callOpts?.actorId);
  const categories = input.categoryIds ?? input.categories ?? [];
  const res = await ctx.executor.execute('pages.create', {
    input: {
      bio: input.bio ?? '', categories, creation_source: 'web', name,
      off_platform_creator_reachout_id: null, page_referrer: null,
      ...(actorId !== undefined ? { actor_id: actorId } : {}), client_mutation_id: createClientMutationId(),
    },
  }, toExecuteOptions(callOpts));
  const payload = isRecord(res.data) ? res.data : isRecord(res.raw.mergedData) ? res.raw.mergedData : {};
  const pageObj = readPath(payload, ['page', 'additional_profile_create.page']);
  const addObj = readPath(payload, ['additional_profile', 'additional_profile_create.additional_profile']);
  const pageId = isRecord(pageObj) ? readString(pageObj, 'id') : undefined;
  const additionalProfileId = isRecord(addObj) ? readString(addObj, 'id') : undefined;
  return { name, ...(pageId !== undefined ? { pageId } : {}), ...(additionalProfileId !== undefined ? { additionalProfileId } : {}), raw: res.data ?? res.raw.mergedData };
}

/** Executes password re-authentication followed by page deletion. */
export async function deletePage(ctx: DomainContext, input: DeletePageInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const pageId = requirePositiveId(input.pageId, 'pageId');
  const password = requireNonEmpty(input.password, 'password');
  const reauthRes = await ctx.executor.execute('pages.deleteReauth', {
    input: { password: { sensitive_string_value: password }, actor_id: pageId, client_mutation_id: createClientMutationId() },
  }, toExecuteOptions(callOpts));
  if (!readReauthOk(reauthRes.data, reauthRes.raw.mergedData)) {
    return { success: false, id: pageId, raw: reauthRes.data ?? reauthRes.raw.mergedData };
  }
  return execPageMutation(ctx, 'pages.delete', pageId, { uid: pageId, ...(input.reason !== undefined ? { reason: input.reason } : {}) }, callOpts);
}

/** Reactivates a previously deactivated/archived page profile. */
export async function reactivatePage(ctx: DomainContext, pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanId = requirePositiveId(pageId, 'pageId');
  return execPageMutation(ctx, 'pages.reactivate', cleanId, { profile_id: cleanId, delegate_page_id: null }, callOpts);
}

/** Submits the legacy REST name-change form and surfaces any 2FA verification context. */
export async function changePageName(ctx: DomainContext, input: ChangePageNameInput, callOpts?: DomainCallOptions): Promise<ChangePageNameResult> {
  const newName = requireNonEmpty(input.newName, 'newName');
  if (ctx.http === undefined || ctx.session === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'http transport and session store are required for changePageName' });
  }
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const expectedActorId = input.pageId !== undefined ? requirePositiveId(input.pageId, 'pageId') : callOpts?.expectedActorId ?? callOpts?.actorId;
  const sessionCtx = await ctx.session.ensureContext({
    channel: 'web',
    ...(expectedActorId !== undefined ? { expectedActorId } : {}),
    ...(callOpts?.signal !== undefined ? { signal: callOpts.signal } : {}),
  });
  const params = new URLSearchParams({
    pseudonymous_name: newName, save_password: input.password ?? '',
    jazoest: computeJazoest(sessionCtx.tokens.lsdToken ?? sessionCtx.tokens.csrfToken ?? ''),
    [profile.formKeys.userId]: ctx.session.getActiveActorId() ?? sessionCtx.userId ?? '', [profile.formKeys.asyncFlag]: '1', [profile.formKeys.reqCounter]: '1',
    [profile.formKeys.csrfToken]: sessionCtx.tokens.csrfToken ?? '', [profile.formKeys.lsdToken]: sessionCtx.tokens.lsdToken ?? '',
    ...(input.twoFactorCode !== undefined ? { approvals_code: input.twoFactorCode } : {}),
    ...(input.encryptedContext !== undefined ? { encrypted_context: input.encryptedContext } : {}),
  });
  const cookieHeader = await ctx.session.getCookieHeader();
  const rawRes = await ctx.http.requestRaw({
    method: 'POST', url: `${profile.origins.web}${profile.paths.accountNameChange}`,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookieHeader ? { Cookie: cookieHeader } : {}) },
    body: params.toString(),
    ...(callOpts?.timeoutMs !== undefined ? { timeoutMs: callOpts.timeoutMs } : {}),
    ...(callOpts?.signal !== undefined ? { signal: callOpts.signal } : {}),
  });
  const rawText = typeof rawRes.body === 'string' ? rawRes.body : JSON.stringify(rawRes.body ?? '');
  return buildChangeNameResult(parseJsonSafe(rawText), rawRes.status);
}

/** Updates one or more category IDs on a managed page. */
export async function updatePageCategory(ctx: DomainContext, pageId: string, categoryIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(pageId, 'pageId');
  if (categoryIds.length === 0) throw new MetaGraphError({ category: 'validation', message: 'categoryIds must not be empty' });
  const cleanCategories = categoryIds.map((id) => requireNonEmpty(id, 'categoryId'));
  return execPageMutation(ctx, 'pages.updateCategory', cleanPageId, {
    ...buildSectionTokens(cleanPageId, '204'),
    input: { actor_id: cleanPageId, category_ids: cleanCategories, client_mutation_id: createClientMutationId() },
    scale: 1,
  }, callOpts);
}

/** Updates street, city, and postal address fields on a managed page. */
export async function updatePageAddress(ctx: DomainContext, input: PageAddressInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(input.pageId, 'pageId');
  return execPageMutation(ctx, 'pages.updateAddress', cleanPageId, {
    ...buildSectionTokens(cleanPageId, '2004'),
    input: {
      address_id: null, city_id: input.cityId ?? null, neighborhood: input.city ?? '',
      privacy: { allow: [], base_state: 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED' },
      set_as_primary: false, street_address: input.street ?? '', zip: input.zip ?? '',
      actor_id: cleanPageId, client_mutation_id: createClientMutationId(),
    },
    scale: 1,
  }, callOpts);
}

function formatTelUri(rawPhone: string): string {
  return rawPhone.startsWith('tel:') ? rawPhone : `tel:${rawPhone.startsWith('+') ? rawPhone : `+${rawPhone}`}`;
}

/** Updates the public phone number on a managed page. */
export async function updatePagePhone(ctx: DomainContext, input: PagePhoneInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(input.pageId, 'pageId');
  const rawPhone = requireNonEmpty(input.phoneNumber, 'phoneNumber');
  return execPageMutation(ctx, 'pages.updatePhone', cleanPageId, {
    ...buildSectionTokens(cleanPageId, '204'),
    input: { phone_number: formatTelUri(rawPhone), actor_id: cleanPageId, client_mutation_id: createClientMutationId() },
    scale: 1,
  }, callOpts);
}

/** Updates the public contact email address on a managed page. */
export async function updatePageEmail(ctx: DomainContext, pageId: string, email: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(pageId, 'pageId');
  const cleanEmail = requireNonEmpty(email, 'email');
  if (!cleanEmail.includes('@')) throw new MetaGraphError({ category: 'validation', message: 'email must contain @' });
  return execPageMutation(ctx, 'pages.updateEmail', cleanPageId, {
    ...buildSectionTokens(cleanPageId, '1204'),
    input: { email_address: cleanEmail, actor_id: cleanPageId, client_mutation_id: createClientMutationId() },
    scale: 1,
  }, callOpts);
}

/** Updates country visibility whitelist/blacklist settings on a managed page. */
export async function updatePageCountryRestrictions(ctx: DomainContext, input: PageCountryRestrictionInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(input.pageId, 'pageId');
  if (input.countries.length === 0) throw new MetaGraphError({ category: 'validation', message: 'countries must not be empty' });
  const countries = input.countries.map((code) => requireNonEmpty(code, 'country'));
  return execPageMutation(ctx, 'pages.updateCountryRestrictions', cleanPageId, {
    input: { country_list: countries, is_blocklist: input.mode === 'BLACKLIST', actor_id: cleanPageId, client_mutation_id: createClientMutationId() },
  }, callOpts);
}

/** Sets or updates the primary custom call-to-action button on a page. */
export async function setPageCustomCta(ctx: DomainContext, input: PageCustomCtaInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(input.pageId, 'pageId');
  const ctaType = requireNonEmpty(input.ctaType, 'ctaType');
  const dest = input.destinationValue?.trim();
  const hasDest = dest !== undefined && dest.length > 0;
  return execPageMutation(ctx, 'pages.setCustomCta', cleanPageId, {
    input: {
      cta_type: ctaType, actor_id: cleanPageId, client_mutation_id: createClientMutationId(),
      ...(hasDest && ctaType === 'CALL' ? { phone_number: formatTelUri(dest) } : {}),
      ...(hasDest && ctaType !== 'CALL' ? { web_uri: dest } : {}),
      ...(input.label !== undefined ? { label: input.label } : {}),
    },
    scale: 1,
  }, callOpts);
}

/** Updates a general selector setting on a managed page (e.g., age restriction). */
export async function updatePageSetting(ctx: DomainContext, input: PageSettingInput, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(input.pageId, 'pageId');
  const nodeId = requireNonEmpty(input.settingKey, 'settingKey');
  return execPageMutation(ctx, 'pages.updateSetting', cleanPageId, {
    input: {
      actor_id: cleanPageId, client_mutation_id: createClientMutationId(),
      entry_point: 'SETTINGS', node_id: nodeId, update_value: input.settingValue, update_value_string: String(input.settingValue),
    },
  }, callOpts);
}

/** Removes the current cover photo from a page profile. */
export async function removePageCoverPhoto(ctx: DomainContext, pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(pageId, 'pageId');
  return execPageMutation(ctx, 'pages.removeCoverPhoto', cleanPageId, {
    input: { user_id: cleanPageId, actor_id: cleanPageId, client_mutation_id: createClientMutationId() }, scale: 1,
  }, callOpts);
}

/** Deletes a specific photo (or avatar/cover media) owned by a page. */
export async function deletePagePhoto(
  ctx: DomainContext, pageId: string, photoId: string,
  options: { readonly isProfilePic?: boolean; readonly isCoverPhoto?: boolean } = {}, callOpts?: DomainCallOptions,
): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(pageId, 'pageId');
  const cleanPhotoId = requirePositiveId(photoId, 'photoId');
  return execPageMutation(ctx, 'pages.deletePhoto', cleanPhotoId, {
    feedLocation: 'MEDIA_VIEWER', focusCommentID: null,
    input: { photo_id: cleanPhotoId, actor_id: cleanPageId, client_mutation_id: createClientMutationId() },
    isProfilePic: options.isProfilePic ?? false, isCoverPhoto: options.isCoverPhoto ?? false, scale: 1,
  }, callOpts);
}

/** Likes a target page using its delegate page ID. */
export async function likePage(ctx: DomainContext, delegatePageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanId = requirePositiveId(delegatePageId, 'delegatePageId');
  const actorId = resolveActorId(ctx, callOpts?.actorId);
  return execPageMutation(ctx, 'pages.like', cleanId, {
    input: { is_tracking_encrypted: false, page_id: cleanId, source: null, tracking: null, ...(actorId !== undefined ? { actor_id: actorId } : {}), client_mutation_id: createClientMutationId() },
    scale: 1,
  }, callOpts);
}

/** Subscribes to / follows a target page ID. */
export async function followPage(ctx: DomainContext, pageId: string, callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanId = requirePositiveId(pageId, 'pageId');
  const actorId = resolveActorId(ctx, callOpts?.actorId);
  return execPageMutation(ctx, 'pages.follow', cleanId, {
    input: { is_tracking_encrypted: false, subscribe_location: 'PROFILE', subscribee_id: cleanId, tracking: null, ...(actorId !== undefined ? { actor_id: actorId } : {}), client_mutation_id: createClientMutationId() },
    scale: 1,
  }, callOpts);
}

/** Invites a validated list of friend IDs to like/follow a page. */
export async function inviteFriendsToLikePage(ctx: DomainContext, pageId: string, inviteeIds: readonly string[], callOpts?: DomainCallOptions): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(pageId, 'pageId');
  if (inviteeIds.length === 0) throw new MetaGraphError({ category: 'validation', message: 'inviteeIds must not be empty' });
  const cleanInvitees = inviteeIds.map((id) => requirePositiveId(id, 'inviteeId'));
  return execPageMutation(ctx, 'pages.inviteFriendsToLike', cleanPageId, {
    input: {
      client_mutation_id: createClientMutationId(), actor_id: cleanPageId,
      invitee_ids: cleanInvitees, invitee_type: 'FRIENDS', profile_id: cleanPageId, referrer: 'FRIEND_INVITER', use_group_selector: false,
    },
  }, callOpts);
}

/** Invites a post reactor to like/follow the target page. */
export async function invitePostLikersToLikePage(
  ctx: DomainContext, pageId: string, postId: string, reactorId: string, callOpts?: DomainCallOptions,
): Promise<PageMutationResult> {
  const cleanPageId = requirePositiveId(pageId, 'pageId');
  const cleanPostId = requirePositiveId(postId, 'postId');
  const cleanReactorId = requirePositiveId(reactorId, 'reactorId');
  return execPageMutation(ctx, 'pages.invitePostLikersToLike', cleanReactorId, {
    input: {
      client_mutation_id: createClientMutationId(), actor_id: cleanPageId,
      invitee_ids: [cleanReactorId], invitee_type: 'REACTORS', post_id: cleanPostId, profile_id: cleanPageId,
    },
  }, callOpts);
}

/** Switches the active session actor context to a target page profile. */
export async function switchToPage(ctx: DomainContext, options: SwitchToPageOptions): Promise<SwitchActorResult> {
  return switchActor(ctx, options);
}
