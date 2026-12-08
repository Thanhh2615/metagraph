import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import { isForbiddenKey, isRecord, readNumber, readString, toFiniteNumber } from '../../core/utils/guard.js';
import {
  type DomainCallOptions, type DomainContext, parseCompactCount, readPath,
  requireActorId, requireNonEmpty, requirePositiveId, toExecuteOptions,
} from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { updatePostPrivacy } from './security.js';
import {
  PROFILE_ROUTE_PATHS, type BulkRouteTokenOptions, type EntityReference, type MutationOutcome,
  type ProfileBasicSection, type ProfileContactSection, type ProfileEducationSection, type ProfileHeaderInfo,
  type ProfileHovercardInfo, type ProfileInfoSectionsResult, type ProfileIntroSection, type ProfileLinksSection,
  type ProfileOverviewResult, type ProfilePersonalDetailsSection, type ProfileRouteType, type ProfileWorkSection,
  type RouteTokenEntry, type UpdateAvatarInput, type UpdateCoverInput, type UpdateNameInput,
} from './types.js';

const APP_SECTION_ID = '2327158227';
const EVERYONE_PRIVACY = {
  allow: [], base_state: 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED',
} as const;
const EMPTY_TOKEN: RouteTokenEntry = { rawSectionToken: '', collectionToken: '', sectionToken: '' };
const ABOUT_SECTIONS_PATH =
  'user.about_app_sections.nodes.0.activeCollections.nodes.0.style_renderer.profile_field_sections';

/** Resolves the active actor ID from explicit options or `SessionStore`, throwing `validation` when missing. */
export function resolveActorId(ctx: DomainContext, options?: DomainCallOptions): string {
  return requireActorId(ctx, options, undefined, 'account');
}

/** Encodes a base64 Relay `app_collection` token for `uid`, `sectionId`, and `collectionId`. */
export function encodeAppCollectionToken(uid: string, sectionId: string, collectionId: string): string {
  return Buffer.from(`app_collection:${uid}:${sectionId}:${collectionId}`, 'utf8').toString('base64');
}

/** Encodes a base64 Relay `app_section` token for `uid` and `sectionId`. */
export function encodeAppSectionToken(uid: string, sectionId: string): string {
  return Buffer.from(`app_section:${uid}:${sectionId}`, 'utf8').toString('base64');
}

/** Builds a canonical profile route path `/${uid}/${routeSuffix}`. */
export function getRouteLink(uid: string, routeType: ProfileRouteType): string {
  return `/${requirePositiveId(uid, 'uid')}/${PROFILE_ROUTE_PATHS[routeType]}`;
}

function parseBulkRoutePayload(
  rawBody: unknown, links: readonly string[], prefixPattern: RegExp,
): Record<string, RouteTokenEntry> {
  const out: Record<string, RouteTokenEntry> = {};
  for (const link of links) out[link] = EMPTY_TOKEN;
  const text = typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody ?? '');
  const firstLine = text.trimStart().replace(prefixPattern, '').split(/\r?\n/)[0]?.trim();
  if (!firstLine) return out;
  try {
    const payloads = readPath(JSON.parse(firstLine), ['payload.payloads', 'payloads']);
    if (!isRecord(payloads)) return out;
    for (const link of links) {
      if (isForbiddenKey(link)) continue;
      const props = readPath(payloads[link], ['result.exports.rootView.props', 'exports.rootView.props']);
      if (!isRecord(props)) continue;
      out[link] = {
        rawSectionToken: readString(props, 'rawSectionToken') ?? '',
        collectionToken: readString(props, 'collectionToken') ?? '',
        sectionToken: readString(props, 'sectionToken') ?? '',
      };
    }
  } catch {
    return out;
  }
  return out;
}

/** Resolves `rawSectionToken`, `collectionToken`, and `sectionToken` for multiple profile routes in one request. */
export async function getBulkRouteTokens(
  ctx: DomainContext, links: readonly string[], options?: BulkRouteTokenOptions,
): Promise<Record<string, RouteTokenEntry>> {
  if (links.length === 0) return {};
  if (ctx.http === undefined || ctx.session === undefined) {
    throw new MetaGraphError({
      category: 'validation', message: 'HttpTransport and SessionStore are required for getBulkRouteTokens',
    });
  }
  const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
  const channel = options?.channel ?? 'web';
  const context = await ctx.session.ensureContext({
    channel, ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const origin = channel === 'business' ? profile.origins.business : profile.origins.web;
  const form = new URLSearchParams();
  form.set('routing_namespace', options?.routingNamespace ?? (channel === 'business' ? 'business_app' : 'web_app'));
  links.forEach((link, idx) => form.set(`route_urls[${idx}]`, link));
  if (context.tokens.csrfToken) form.set(profile.formKeys.csrfToken, context.tokens.csrfToken);
  form.set(profile.formKeys.userId, context.userId);
  form.set(profile.formKeys.actorId, context.activeActorId);
  form.set(profile.formKeys.asyncFlag, '1');
  const raw = await ctx.http.requestRaw({
    method: 'POST', url: `${origin}${profile.paths.bulkRoute}`, body: form.toString(),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': profile.headers.userAgent,
      ...(context.cookieHeader ? { Cookie: context.cookieHeader } : {}),
    },
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  return parseBulkRoutePayload(raw.body, links, profile.responsePrefixPattern);
}

/** Fetches basic profile header information via `account.viewerProfile`. */
export async function getProfileHeader(
  ctx: DomainContext, uid: string, options?: DomainCallOptions,
): Promise<ProfileHeaderInfo> {
  const cleanUid = requirePositiveId(uid, 'uid');
  const vars = {
    scale: 1, selectedID: cleanUid, selectedSpaceType: 'community',
    shouldUseFXIMProfilePicEditor: false, userID: cleanUid,
  };
  const res = await ctx.executor.execute<unknown>('account.viewerProfile', vars, toExecuteOptions(options));
  const userObj =
    readPath(res.raw.mergedData, ['user.profile_header_renderer.user', 'user', 'viewer.actor']) ?? res.data;
  const rec = isRecord(userObj) ? userObj : {};
  const name = readString(rec, 'name');
  const url = readString(rec, 'url');
  const pic = rec['profile_picture'];
  const avatarUrl = isRecord(pic) ? readString(pic, 'uri') : undefined;
  const cover = rec['cover_photo'];
  const coverPhoto = isRecord(cover) && isRecord(cover['photo']) ? cover['photo']['image'] : undefined;
  const coverUrl = isRecord(coverPhoto) ? readString(coverPhoto, 'uri') : undefined;
  return {
    id: readString(rec, 'id') ?? cleanUid,
    ...(name !== undefined ? { name } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
    ...(coverUrl !== undefined ? { coverUrl } : {}),
    raw: res.data,
  };
}

/** Fetches profile hovercard details via `account.hovercard`. */
export async function getProfileHovercard(
  ctx: DomainContext, uid: string, options?: DomainCallOptions,
): Promise<ProfileHovercardInfo> {
  const cleanUid = requirePositiveId(uid, 'uid');
  const vars = { actionBarRenderLocation: 'WWW_HOVERCARD', context: 'DEFAULT', entityID: cleanUid, scale: 1 };
  const res = await ctx.executor.execute<unknown>('account.hovercard', vars, toExecuteOptions(options));
  const renderer = isRecord(res.data) ? res.data : {};
  const pageRec = isRecord(renderer['page']) ? renderer['page'] : undefined;
  const userRec = isRecord(renderer['user']) ? renderer['user'] : undefined;
  const target = pageRec ?? userRec ?? renderer;
  const name = readString(target, 'name');
  return {
    id: readString(target, 'id') ?? cleanUid,
    ...(name !== undefined ? { name } : {}),
    isPage: pageRec !== undefined, raw: res.data,
  };
}

function extractFieldSections(payload: unknown): readonly Record<string, unknown>[] {
  const direct = Array.isArray(payload) ? payload : readPath(payload, [ABOUT_SECTIONS_PATH]);
  return Array.isArray(direct) ? direct.filter((item): item is Record<string, unknown> => isRecord(item)) : [];
}

function findProfileFields(
  sections: readonly Record<string, unknown>[], sectionType: string, fieldType?: string,
): Record<string, unknown>[] {
  const sec = sections.find((item) => readString(item, 'field_section_type') === sectionType);
  const pf = sec !== undefined && isRecord(sec['profile_fields']) ? sec['profile_fields'] : undefined;
  const nodes = pf !== undefined && Array.isArray(pf['nodes']) ? pf['nodes'] : [];
  return nodes.filter(
    (node): node is Record<string, unknown> =>
      isRecord(node) && (fieldType === undefined || readString(node, 'field_type') === fieldType),
  );
}

function readFieldText(field: Record<string, unknown> | undefined): string | null {
  return field !== undefined && isRecord(field['title']) ? (readString(field['title'], 'text') ?? null) : null;
}

function readFieldEntity(field: Record<string, unknown> | undefined): EntityReference | null {
  if (field === undefined) return null;
  const title = isRecord(field['title']) ? field['title'] : undefined;
  const ranges = title !== undefined && Array.isArray(title['ranges']) ? title['ranges'] : [];
  const firstRange = isRecord(ranges[0]) ? ranges[0] : undefined;
  const entity = firstRange !== undefined && isRecord(firstRange['entity']) ? firstRange['entity'] : undefined;
  const entityId = entity !== undefined ? (readString(entity, 'id') ?? null) : null;
  return { text: title !== undefined ? (readString(title, 'text') ?? null) : null, id: entityId };
}

function parseContactSection(sections: readonly Record<string, unknown>[]): ProfileContactSection {
  const phoneNumber = readFieldText(findProfileFields(sections, 'directory_phone', 'profile_phone')[0]);
  const emailAddress = readFieldText(findProfileFields(sections, 'directory_email', 'profile_email')[0]);
  let chatUrl: string | null = null;
  let chatNumber: string | null = null;
  for (const sec of sections) {
    const secType = readString(sec, 'field_section_type') ?? '';
    if (!secType.startsWith('directory_') || secType === 'directory_phone' || secType === 'directory_email') continue;
    const first = findProfileFields(sections, secType)[0];
    if (first === undefined) continue;
    const linkUrl = readString(first, 'link_url');
    chatUrl = chatUrl ?? linkUrl ?? null;
    chatNumber = chatNumber ?? (linkUrl === undefined ? readFieldText(first) : null);
  }
  return { phoneNumber, emailAddress, chatUrl, chatNumber };
}

function parseSectionByRoute(routeType: ProfileRouteType, payload: unknown): unknown {
  const s = extractFieldSections(payload);
  switch (routeType) {
    case 'DIRECTORY_CONTACT_INFO':
      return parseContactSection(s);
    case 'DIRECTORY_INTRO':
      return { bio: readFieldText(findProfileFields(s, 'directory_bio', 'bio')[0]) } satisfies ProfileIntroSection;
    case 'DIRECTORY_BASIC_INFO':
      return {
        businessAddress: readFieldText(findProfileFields(s, 'directory_business_address', 'address')[0]),
        businessHours: readFieldText(findProfileFields(s, 'directory_business_hours', 'business_hours')[0]),
      } satisfies ProfileBasicSection;
    case 'DIRECTORY_LINKS':
      return {
        websites: findProfileFields(s, 'directory_links', 'website').map((f) => readFieldText(f)),
      } satisfies ProfileLinksSection;
    case 'DIRECTORY_PERSONAL_DETAILS':
      return {
        location: readFieldEntity(findProfileFields(s, 'directory_location', 'current_city')[0]),
        hometown: readFieldEntity(findProfileFields(s, 'directory_hometown', 'hometown')[0]),
        birthday: readFieldText(findProfileFields(s, 'directory_birthday', 'birthday')[0]),
        gender: readFieldText(findProfileFields(s, 'directory_gender', 'gender')[0]),
      } satisfies ProfilePersonalDetailsSection;
    case 'DIRECTORY_WORK':
      return {
        works: findProfileFields(s, 'directory_work', 'work').map(
          (f) => readFieldEntity(f) ?? { text: null, id: null },
        ),
      } satisfies ProfileWorkSection;
    case 'DIRECTORY_EDUCATION':
      return {
        university: readFieldEntity(findProfileFields(s, 'directory_college', 'education')[0]),
        highSchool: readFieldEntity(findProfileFields(s, 'directory_high_school', 'education')[0]),
      } satisfies ProfileEducationSection;
    default:
      return payload;
  }
}

async function fetchAboutSectionWithToken(
  ctx: DomainContext, uid: string, tok: RouteTokenEntry, options?: BulkRouteTokenOptions,
): Promise<unknown> {
  const vars = {
    appSectionFeedKey: `ProfileAppSectionFeed_timeline_nav_app_sections__${tok.rawSectionToken}`,
    rawSectionToken: tok.rawSectionToken, collectionToken: tok.collectionToken, sectionToken: tok.sectionToken,
    scale: 1, showReactions: true, userID: uid, pageID: uid,
  };
  return (await ctx.executor.execute<unknown>('account.aboutSection', vars, toExecuteOptions(options))).data;
}

/** Fetches a single profile about/directory section using bulk route tokens. */
export async function getProfileAboutSection(
  ctx: DomainContext, uid: string, routeType: ProfileRouteType, options?: BulkRouteTokenOptions,
): Promise<unknown> {
  const cleanUid = requirePositiveId(uid, 'uid');
  const link = getRouteLink(cleanUid, routeType);
  const tokens = await getBulkRouteTokens(ctx, [link], options);
  return fetchAboutSectionWithToken(ctx, cleanUid, tokens[link] ?? EMPTY_TOKEN, options);
}

/** Fetches and parses multiple profile sections in parallel with one bulk route token call. */
export async function getProfileInfoSections(
  ctx: DomainContext, uid: string, routeTypes: readonly ProfileRouteType[], options?: BulkRouteTokenOptions,
): Promise<ProfileInfoSectionsResult> {
  const cleanUid = requirePositiveId(uid, 'uid');
  const linkMap = new Map<string, ProfileRouteType>();
  for (const rt of routeTypes) {
    const link = getRouteLink(cleanUid, rt);
    if (!linkMap.has(link)) linkMap.set(link, rt);
  }
  const tokens = await getBulkRouteTokens(ctx, [...linkMap.keys()], options);
  const result: Record<string, unknown> = {};
  await Promise.all(
    [...linkMap.entries()].map(async ([link, rt]) => {
      const raw = await fetchAboutSectionWithToken(ctx, cleanUid, tokens[link] ?? EMPTY_TOKEN, options);
      result[rt] = parseSectionByRoute(rt, raw);
    }),
  );
  return result;
}

/** Combines profile header, overview section, and basic info section into a single summary. */
export async function getProfileOverview(
  ctx: DomainContext, uid: string,
  options?: BulkRouteTokenOptions & { readonly includeOverview?: boolean; readonly includeBasicInfo?: boolean },
): Promise<ProfileOverviewResult> {
  const header = await getProfileHeader(ctx, uid, options);
  const overviewSection = options?.includeOverview === false
    ? undefined : await getProfileAboutSection(ctx, uid, 'ABOUT_OVERVIEW', options);
  const basicInfoSection = options?.includeBasicInfo === false
    ? undefined : await getProfileAboutSection(ctx, uid, 'ABOUT_BASIC_INFO', options);
  return {
    header,
    ...(overviewSection !== undefined ? { overviewSection } : {}),
    ...(basicInfoSection !== undefined ? { basicInfoSection } : {}),
  };
}

/** Extracts the profile birthday string from `DIRECTORY_PERSONAL_DETAILS`. */
export async function getProfileBirthday(
  ctx: DomainContext, uid: string, options?: BulkRouteTokenOptions,
): Promise<string> {
  const sections = await getProfileInfoSections(ctx, uid, ['DIRECTORY_PERSONAL_DETAILS'], options);
  return sections.DIRECTORY_PERSONAL_DETAILS?.birthday ?? '';
}

/** Fetches the friend count label and parsed integer count via `account.tilesFeed`. */
export async function getProfileFriendCount(
  ctx: DomainContext, uid: string, options?: DomainCallOptions,
): Promise<{ readonly text: string | undefined; readonly count: number }> {
  const cleanUid = requirePositiveId(uid, 'uid');
  const vars = { count: 2, cursor: 'photos', renderLocation: null, scale: 1, useDefaultActor: false, id: cleanUid };
  const res = await ctx.executor.execute<unknown>('account.tilesFeed', vars, toExecuteOptions(options));
  const rawText = readPath(res.raw.mergedData, ['node.profile_tile_sections.edges.0.node.subtitle.text']) ??
    readPath(res.data, ['edges.0.node.subtitle.text']);
  const text = typeof rawText === 'string' ? rawText : undefined;
  return { text, count: parseCompactCount(text) };
}

/** Fetches the account/page creation timestamp from profile transparency records. */
export async function getProfileCreationDate(
  ctx: DomainContext, pageId: string, options?: DomainCallOptions,
): Promise<number | null> {
  const cleanId = requirePositiveId(pageId, 'pageId');
  const res = await ctx.executor.execute<unknown>(
    'account.profileTransparency', { pageID: cleanId, scale: 1 }, toExecuteOptions(options),
  );
  const rawItems = readPath(res.raw.mergedData, ['page.pages_transparency_info.history_items']) ??
    readPath(res.data, ['history_items']);
  if (!Array.isArray(rawItems)) return null;
  for (const item of rawItems) {
    if (isRecord(item) && readString(item, 'item_type') === 'CREATION') {
      return toFiniteNumber(item['event_time']) ?? null;
    }
  }
  return null;
}

async function runMutation(
  ctx: DomainContext, opKey: string, variables: Readonly<Record<string, unknown>>, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const res = await ctx.executor.execute<unknown>(opKey, variables, toExecuteOptions(options));
  return { success: res.data !== undefined, data: res.data, raw: res.raw };
}

/** Validates a candidate profile name via `account.validateName`. */
export async function validateProfileName(
  ctx: DomainContext, input: UpdateNameInput, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const vars = {
    identity_ids: [actorId], first_name: requireNonEmpty(input.firstName, 'firstName'),
    middle_name: input.middleName ?? '', last_name: requireNonEmpty(input.lastName, 'lastName'),
    scale: 1, platform: 'WEB',
  };
  const res = await ctx.executor.execute<unknown>('account.validateName', vars, toExecuteOptions(options));
  const errMsg = readPath(res.data, ['error_message']);
  return { success: errMsg === null || errMsg === undefined, data: res.data, raw: res.raw };
}

/** Updates the active account profile name via `account.updateName`. */
export async function updateProfileName(
  ctx: DomainContext, input: UpdateNameInput, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const firstName = requireNonEmpty(input.firstName, 'firstName');
  const lastName = requireNonEmpty(input.lastName, 'lastName');
  if (input.skipValidation !== true) {
    const validation = await validateProfileName(ctx, input, options);
    if (!validation.success) return { success: false, data: validation.data, raw: validation.raw };
  }
  const middle = input.middleName?.trim();
  const fullName = input.fullName?.trim() || [firstName, middle, lastName].filter(Boolean).join(' ');
  const vars = {
    client_mutation_id: createClientMutationId(), family_device_id: 'device_id_token',
    identity_ids: [actorId], full_name: fullName, first_name: firstName,
    middle_name: middle ?? '', last_name: lastName, interface: 'WEB',
  };
  return runMutation(ctx, 'account.updateName', vars, options);
}

/** Updates the profile bio text via `account.updateBio`. */
export async function updateProfileBio(
  ctx: DomainContext, bio: string, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const rawTileKey = `profile_tile_view:${actorId}:intro:intro_bio:intro_card_bio:profile_timeline:1`;
  const vars = {
    input: {
      bio: requireNonEmpty(bio, 'bio'), publish_bio_feed_story: false,
      actor_id: actorId, client_mutation_id: createClientMutationId(),
    },
    hasProfileTileViewID: true, scale: 1, useDefaultActor: false,
    profileTileViewID: Buffer.from(rawTileKey, 'utf8').toString('base64'),
  };
  return runMutation(ctx, 'account.updateBio', vars, options);
}

/** Updates the profile avatar to an existing uploaded `photoId` via `account.updateAvatar`. */
export async function updateProfileAvatar(
  ctx: DomainContext, input: UpdateAvatarInput, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const photoId = requirePositiveId(input.photoId, 'photoId');
  const isPage = input.isPage === true;
  const vars = {
    input: {
      caption: '', existing_photo_id: photoId, expiration_time: null, profile_id: actorId,
      profile_pic_method: 'EXISTING', profile_pic_source: 'TIMELINE',
      scaled_crop_rect: { height: 0.75001, width: 1, x: 0, y: 0.125 },
      skip_cropping: true, actor_id: actorId, client_mutation_id: createClientMutationId(),
    },
    isPage, isProfile: !isPage, sectionToken: 'UNKNOWN', collectionToken: 'UNKNOWN', scale: 1,
  };
  const outcome = await runMutation(ctx, 'account.updateAvatar', vars, options);
  if (outcome.success && input.privacy !== undefined) {
    const storyId = readPath(outcome.data, ['profile_photo.id', 'profilePhoto.id']) ?? photoId;
    if (typeof storyId === 'string' && storyId.length > 0) {
      await updatePostPrivacy(ctx, storyId, input.privacy, options);
    }
  }
  return outcome;
}

/** Updates the profile cover photo to an existing uploaded `photoId` via `account.updateCover`. */
export async function updateProfileCover(
  ctx: DomainContext, input: UpdateCoverInput, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const photoId = requirePositiveId(input.photoId, 'photoId');
  const vars = {
    input: {
      cover_photo_id: photoId, focus: input.focus ?? { x: 0.5, y: 0.49943302622253705 },
      target_user_id: actorId, actor_id: actorId, client_mutation_id: createClientMutationId(),
    },
    scale: 1, contextualProfileContext: null,
  };
  return runMutation(ctx, 'account.updateCover', vars, options);
}

function sectionMutationVars(
  actorId: string, collectionId: string, input: Record<string, unknown>, includeDefaultActor = false,
): Record<string, unknown> {
  return {
    collectionToken: encodeAppCollectionToken(actorId, APP_SECTION_ID, collectionId),
    input: { ...input, actor_id: actorId, client_mutation_id: createClientMutationId() },
    scale: 1, sectionToken: encodeAppSectionToken(actorId, APP_SECTION_ID),
    ...(includeDefaultActor ? { useDefaultActor: false } : {}),
  };
}

/** Updates the profile gender field via `account.updateGender`. */
export async function updateProfileGender(
  ctx: DomainContext, gender: string, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const input = {
    allow_preferred_pronoun_for_all_genders: true, custom_genders: null, is_visible: true,
    new_gender: requireNonEmpty(gender, 'gender'), preferred_pronoun_enum: null, privacy: null,
  };
  return runMutation(ctx, 'account.updateGender', sectionMutationVars(actorId, '204', input), options);
}

/** Updates the profile website link via `account.updateWebsite`. */
export async function updateProfileWebsite(
  ctx: DomainContext, website: string, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const input = { websites: [{ id: null, privacy: EVERYONE_PRIVACY, website: requireNonEmpty(website, 'website') }] };
  return runMutation(ctx, 'account.updateWebsite', sectionMutationVars(actorId, '204', input, true), options);
}

/** Updates the profile current city via typeahead resolution + `account.updateCity`. */
export async function updateProfileAddress(
  ctx: DomainContext, cityQueryOrId: string, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const actorId = resolveActorId(ctx, options);
  const rawInput = requireNonEmpty(cityQueryOrId, 'cityQueryOrId');
  let cityId = rawInput;
  if (!/^[1-9]\d*$/.test(rawInput)) {
    const vars = {
      params: {
        caller: 'PROFILE_ABOUT', country_filter: null, geocode_fallback: false,
        integration_strategy: 'STRING_MATCH', page_category: ['CITY', 'SUBCITY'],
        provider: 'HERE_THRIFT', query: rawInput, radius: null,
        result_ordering: 'INTERLEAVE', search_type: 'CITY_TYPEAHEAD',
      },
      max_results: 10, photo_width: 50, photo_height: 50,
    };
    const lookup = await ctx.executor.execute<unknown>('account.locationTypeahead', vars, toExecuteOptions(options));
    const resolved = readPath(lookup.data, ['edges.0.node.page.id']) ??
      readPath(lookup.raw.mergedData, ['city_street_search.street_results.edges.0.node.page.id']);
    if (typeof resolved === 'string' && resolved.length > 0) cityId = resolved;
  }
  const vars = sectionMutationVars(actorId, '202', { current_city_id: cityId, privacy: EVERYONE_PRIVACY }, true);
  return runMutation(ctx, 'account.updateCity', vars, options);
}

/** Toggles profile private sharing lock via `account.lockProfile`. */
export async function setProfileLock(
  ctx: DomainContext, enable: boolean, options?: DomainCallOptions,
): Promise<MutationOutcome> {
  const res = await ctx.executor.execute<unknown>('account.lockProfile', { enable }, toExecuteOptions(options));
  const bundle = readPath(res.raw.mergedData, [
    'toggle_wem_private_sharing_control_enabled', 'wem_private_sharing_bundle',
  ]);
  const success = Boolean(bundle) || readNumber(isRecord(res.data) ? res.data : {}, 'ok') !== undefined;
  return { success, data: bundle ?? res.data, raw: res.raw };
}
