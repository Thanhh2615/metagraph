import { randomUUID } from 'node:crypto';
import { MetaGraphError } from '../../core/protocol/errors.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type ConnectionSlice, type DomainCallOptions, type DomainContext, extractConnection,
  parseCompactCount, readPath, requireNonEmpty, requirePositiveId, toExecuteOptions,
} from '../_shared/context.js';
import { type CursorPageResult, paginateCursor, type PaginateCursorResult } from '../_shared/pagination.js';
import type {
  GroupDetailInfo, GroupDiscussionContext, GroupInfoMode, GroupMemberEntry, GroupPendingJoinEntry,
  GroupSearchResult, GroupsPaginationOptions, GroupSuggestionEntry, GroupSummary, ListGroupMembersOptions,
  ListProfileGroupsOptions, SearchGroupsByKeywordOptions, SearchGroupsByLocationOptions,
} from './types.js';

const GROUP_ID_PATTERN = /^[a-zA-Z0-9._-]{1,100}$/;
const NUMERIC_ID_PATTERN = /^\d+$/;
const GROUP_URL_PATTERN = /^(?:https?:\/\/)?[^/]+\/groups\/([^/?#]+)/i;

/** Validates a group numeric ID or vanity slug against `[a-zA-Z0-9._-]{1,100}`. */
export function validateGroupIdentifier(identifier: string, fieldName = 'groupId'): string {
  const trimmed = typeof identifier === 'string' ? identifier.trim() : '';
  if (!GROUP_ID_PATTERN.test(trimmed)) {
    throw new MetaGraphError({ category: 'validation', message: `${fieldName} must be 1-100 chars [a-zA-Z0-9._-]` });
  }
  return trimmed;
}

/** Extracts a group ID or slug from a direct identifier or group URL and validates it. */
export function normalizeGroupIdentifier(raw: string, fieldName = 'groupId'): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  return validateGroupIdentifier(GROUP_URL_PATTERN.exec(trimmed)?.[1] ?? trimmed, fieldName);
}

/** Resolves explicit or active session actor ID for group operations. */
export function resolveGroupsActorId(ctx: DomainContext, options?: DomainCallOptions): string {
  const candidate = options?.expectedActorId ?? options?.actorId ?? ctx.session?.getActiveActorId();
  if (candidate !== undefined && candidate.trim().length > 0) return candidate.trim();
  throw new MetaGraphError({ category: 'validation', message: 'Active actorId is required for group operations' });
}

/** Builds standardized `paginateCursor` arguments for group queries. */
export function makeGroupPaginationArgs<T>(
  options: GroupsPaginationOptions | undefined,
  getId: (item: T) => string,
  fetchPage: (cursor: string | undefined) => Promise<CursorPageResult<T>>,
  resetOnInvalidFirstCursor = false,
) {
  return {
    getId,
    fetchPage,
    ...(resetOnInvalidFirstCursor ? { resetOnInvalidFirstCursor: true } : {}),
    ...(options?.cursor !== undefined ? { initialCursor: options.cursor } : {}),
    ...(options?.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    ...(options?.maxItems !== undefined ? { maxItems: options.maxItems } : {}),
    ...(options?.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  };
}

function paginateGroupQuery<T>(
  ctx: DomainContext, opKey: string, buildVars: (cursor: string | undefined) => Record<string, unknown>,
  paths: readonly string[], mapNode: (node: unknown) => T | undefined, getId: (item: T) => string, options?: GroupsPaginationOptions,
): Promise<PaginateCursorResult<T>> {
  return paginateCursor(makeGroupPaginationArgs(options, getId, async (cursor) => {
    const res = await ctx.executor.execute<unknown>(opKey, buildVars(cursor), toExecuteOptions(options));
    return extractConnection({ data: res.raw.mergedData }, paths, mapNode);
  }));
}

async function fetchVerifiedGroup(
  ctx: DomainContext, opKey: string, vars: Record<string, unknown>, cleanGroupId: string, label: string, options?: DomainCallOptions,
): Promise<Record<string, unknown>> {
  const res = await ctx.executor.execute<unknown>(opKey, vars, toExecuteOptions(options));
  const raw = readPath(res.raw.mergedData, ['group']);
  if (!isRecord(raw)) throw new MetaGraphError({ category: 'upstream', message: `${label} payload is missing` });
  const returnedId = readString(raw, 'id');
  if (NUMERIC_ID_PATTERN.test(cleanGroupId) && returnedId !== cleanGroupId) {
    throw new MetaGraphError({ category: 'upstream', message: `${label} target mismatch` });
  }
  if (!returnedId) throw new MetaGraphError({ category: 'upstream', message: `${label} identifier is missing` });
  return raw;
}

/** Fetches the basic header record for `groupId`. */
export function getGroupBasicInfo(ctx: DomainContext, groupId: string, options?: DomainCallOptions & { readonly currentSection?: string }): Promise<Record<string, unknown>> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  return fetchVerifiedGroup(
    ctx, 'groups.getBasicInfo',
    { currentSection: options?.currentSection ?? null, groupID: cleanGroupId, inviteShortLinkKey: null, isChainingRecommendationUnit: false, scale: 1 },
    cleanGroupId, 'Group basic info', options,
  );
}

/** Fetches the detailed about record for `groupId`. */
export function getGroupAboutInfo(ctx: DomainContext, groupId: string, options?: DomainCallOptions): Promise<Record<string, unknown>> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  return fetchVerifiedGroup(ctx, 'groups.getAboutInfo', { groupID: cleanGroupId, scale: 1 }, cleanGroupId, 'Group about info', options);
}

function readNestedText(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  const val = readPath(record, keys);
  if (typeof val === 'string' && val.trim().length > 0) return val.trim();
  const text = isRecord(val) ? readString(val, 'text')?.trim() : undefined;
  return text !== undefined && text.length > 0 ? text : undefined;
}

function isFatalReadError(error: unknown): boolean {
  return error instanceof MetaGraphError && (error.category === 'checkpoint' || error.category === 'auth' || error.category === 'aborted' || error.category === 'validation');
}

/** Fetches combined basic and about metadata for `groupId` in `BASIC`, `ADVANCE`, or `ALL` mode. */
export async function getGroupInfo(ctx: DomainContext, groupId: string, mode: GroupInfoMode = 'ALL', options?: DomainCallOptions): Promise<GroupDetailInfo> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  const readOpt = async (fn: () => Promise<Record<string, unknown>>): Promise<Record<string, unknown> | undefined> => {
    try { return await fn(); } catch (error) { if (mode !== 'ALL' || isFatalReadError(error)) throw error; return undefined; }
  };
  const aboutRaw = mode !== 'BASIC' ? await readOpt(() => getGroupAboutInfo(ctx, cleanGroupId, options)) : undefined;
  const basicRaw = mode !== 'ADVANCE' ? await readOpt(() => getGroupBasicInfo(ctx, cleanGroupId, options)) : undefined;
  if (basicRaw === undefined && aboutRaw === undefined) {
    throw new MetaGraphError({ category: 'upstream', message: `Group information unavailable for '${cleanGroupId}'` });
  }
  const primary = basicRaw ?? aboutRaw ?? {};
  const about = aboutRaw ?? basicRaw ?? {};
  const name = readString(primary, 'name') ?? readString(about, 'name');
  const description = readNestedText(about, ['description']);
  const privacy = readNestedText(about, ['privacy_info.title', 'privacy_info', 'privacy']);
  const countRaw = readPath(about, ['group_member_profiles.count', 'group_member_profiles.formatted_count_text']);
  const memberCount = countRaw !== undefined ? parseCompactCount(String(countRaw)) : undefined;
  const viewerJoinState = readString(primary, 'viewer_join_state') ?? readString(primary, 'viewer_forum_join_state');
  return {
    id: readString(primary, 'id') ?? readString(about, 'id') ?? cleanGroupId,
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(privacy !== undefined ? { privacy } : {}),
    ...(memberCount !== undefined ? { memberCount } : {}),
    ...(viewerJoinState !== undefined ? { viewerJoinState } : {}),
    ...(basicRaw !== undefined ? { basicRaw } : {}),
    ...(aboutRaw !== undefined ? { aboutRaw } : {}),
    completeness: mode === 'ALL' && (basicRaw === undefined || aboutRaw === undefined) ? 'partial' : 'complete',
  };
}

/** Reads group discussion root state including anonymous posting readiness. */
export async function getGroupDiscussionContext(ctx: DomainContext, groupId: string, options?: DomainCallOptions): Promise<GroupDiscussionContext> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  const res = await ctx.executor.execute<unknown>(
    'groups.getDiscussionContext',
    {
      autoOpenChat: false, creative_provider_id: null, feedbackSource: 0, feedLocation: 'GROUP', feedType: 'DISCUSSION', filter_topic_id: null,
      focusCommentID: null, groupID: cleanGroupId, hasHoistStories: false, hoistedSectionHeaderType: 'notifications', hoistStories: [],
      hoistStoriesCount: 0, privacySelectorRenderLocation: 'STREAM', regular_stories_count: 1, regular_stories_stream_initial_count: 1,
      renderLocation: 'group', scale: 1, shouldDeferMainFeed: false, sortingSetting: 'TOP_POSTS', threadID: '', useDefaultActor: false,
    },
    toExecuteOptions(options),
  );
  const root = readPath(res.raw.mergedData, ['group', 'node']);
  const rec = isRecord(root) ? root : {};
  const viewerJoinState = readString(rec, 'viewer_join_state') ?? readString(rec, 'viewer_forum_join_state');
  return {
    groupId: readString(rec, 'id') ?? cleanGroupId,
    ...(viewerJoinState !== undefined ? { viewerJoinState } : {}),
    ...(typeof rec['anonymous_posting_enabled'] === 'boolean' ? { canPostAnonymously: rec['anonymous_posting_enabled'] } : {}),
    raw: res.raw.mergedData,
  };
}

function mapGroupSummary(raw: unknown): GroupSummary | undefined {
  if (!isRecord(raw)) return undefined;
  const target = isRecord(raw['group']) ? raw['group'] : raw;
  const id = readString(target, 'id')?.trim();
  if (!id) return undefined;
  const url = readString(target, 'url')?.trim();
  const viewerJoinState = readString(target, 'viewer_join_state') ?? readString(target, 'viewer_forum_join_state');
  return { id, name: readString(target, 'name') ?? '', ...(url ? { url } : {}), ...(viewerJoinState !== undefined ? { viewerJoinState } : {}), raw };
}

/** Lists group members using cursor pagination. */
export function listGroupMembers(ctx: DomainContext, groupId: string, options?: ListGroupMembersOptions): Promise<PaginateCursorResult<GroupMemberEntry>> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  return paginateGroupQuery(
    ctx, 'groups.listMembers',
    (cursor) => ({ count: options?.count ?? 10, cursor: cursor ?? null, recruitingGroupFilterNonCompliant: false, scale: 1, id: cleanGroupId }),
    ['data.node.new_members', 'data.group.new_members'],
    (raw) => {
      if (!isRecord(raw)) return undefined;
      const inner = isRecord(raw['node']) ? raw['node'] : raw;
      const id = readString(inner, 'id')?.trim();
      if (!id) return undefined;
      const name = readString(inner, 'name');
      const url = readString(inner, 'url');
      return { id, ...(name !== undefined ? { name } : {}), ...(url !== undefined ? { url } : {}), raw };
    },
    (item) => item.id, options,
  );
}

/** Lists groups joined by the active user. */
export function listJoinedGroups(ctx: DomainContext, options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>> {
  return paginateGroupQuery(
    ctx, 'groups.listJoined', (cursor) => ({ count: 20, cursor: cursor ?? null, ordering: ['viewer_added'], scale: 1 }),
    ['data.viewer.all_joined_groups.tab_groups_list', 'data.viewer.all_joined_groups', 'data.all_joined_groups'], mapGroupSummary, (item) => item.id, options,
  );
}

/** Lists groups from a profile's collection token. */
export function listProfileGroups(ctx: DomainContext, options: ListProfileGroupsOptions): Promise<PaginateCursorResult<GroupSummary>> {
  const cleanToken = requireNonEmpty(options.collectionToken, 'collectionToken');
  return paginateGroupQuery(
    ctx, 'groups.listProfileCollection', (cursor) => ({ count: options.count ?? 8, cursor: cursor ?? null, scale: 1, search: null, id: cleanToken }),
    ['data.node.pageItems'], mapGroupSummary, (item) => item.id, options,
  );
}

/** Lists groups managed by the active user. */
export function listManagedGroups(ctx: DomainContext, options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>> {
  return paginateGroupQuery(
    ctx, 'groups.listManaged', (cursor) => ({ count: 10, cursor: cursor ?? null }),
    ['data.viewer.groups_tab.tab_groups_list'], mapGroupSummary, (item) => item.id, options,
  );
}

/** Lists pending group join requests for the active user. */
export function listPendingGroupJoins(ctx: DomainContext, options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupPendingJoinEntry>> {
  return paginateGroupQuery(
    ctx, 'groups.listPendingJoins', (cursor) => ({ count: 20, cursor: cursor ?? null, scale: 1 }),
    ['data.viewer.pending_groups', 'data.pending_groups'],
    (raw) => { const s = mapGroupSummary(raw); return s !== undefined ? { id: s.id, name: s.name, raw: s.raw } : undefined; },
    (item) => item.id, options,
  );
}

function unwrapSerpGroupEdge(edge: unknown): GroupSearchResult | undefined {
  if (!isRecord(edge)) return undefined;
  const strategy = isRecord(edge['rendering_strategy']) ? edge['rendering_strategy'] : isRecord(edge['relay_rendering_strategy']) ? edge['relay_rendering_strategy'] : undefined;
  const vm = strategy !== undefined && isRecord(strategy['view_model']) ? strategy['view_model'] : edge['node'];
  if (!isRecord(vm)) return undefined;
  const profile = isRecord(vm['profile']) ? vm['profile'] : isRecord(vm['group']) ? vm['group'] : vm;
  const id = readString(profile, 'id');
  const name = readString(profile, 'name');
  return { ...(id !== undefined ? { id } : {}), ...(name !== undefined ? { name } : {}), raw: vm };
}

function extractSerpGroupSlice(mergedData: unknown): ConnectionSlice<GroupSearchResult> {
  const conn = readPath({ data: mergedData }, ['data.serpResponse.results', 'data.search_results']);
  if (!isRecord(conn)) return { items: [], hasNextPage: false };
  const edges = Array.isArray(conn['edges']) ? conn['edges'] : [];
  const items = edges.map(unwrapSerpGroupEdge).filter((item): item is GroupSearchResult => item !== undefined);
  const pageInfo = isRecord(conn['page_info']) ? conn['page_info'] : undefined;
  const endCursor = pageInfo !== undefined ? readString(pageInfo, 'end_cursor')?.trim() : undefined;
  return { items, hasNextPage: pageInfo?.['has_next_page'] === true, ...(endCursor ? { endCursor } : {}) };
}

function buildGroupSearchVars(keyword: string, experienceType: string, filters: readonly string[], count: number, cursor: string | undefined): Record<string, unknown> {
  return {
    count, allow_streaming: false,
    args: {
      callsite: 'groups_search', config: { exact_match: false, high_confidence_config: null, intercept_config: null, sts_disambiguation: null, watch_config: null },
      context: { bsid: randomUUID(), tsid: null },
      experience: { client_defined_experiences: ['ADS_PARALLEL_FETCH'], encoded_server_defined_params: null, item_id: null, type: experienceType },
      filters, text: keyword,
    },
    cursor: cursor ?? null, feedbackSource: 23, fetch_filters: true, renderLocation: 'search_results_page', scale: 1, stream_initial_count: 0, useDefaultActor: false,
  };
}

/** Searches groups globally by keyword using cursor pagination. */
export function searchGroupsByKeyword(ctx: DomainContext, keyword: string, options?: SearchGroupsByKeywordOptions): Promise<PaginateCursorResult<GroupSearchResult>> {
  const cleanKeyword = requireNonEmpty(keyword, 'keyword');
  let seq = 0;
  return paginateCursor(makeGroupPaginationArgs(options, (item) => item.id ?? `search-${seq++}`, async (cursor) => {
    const res = await ctx.executor.execute<unknown>('groups.searchByKeyword', buildGroupSearchVars(cleanKeyword, 'GROUPS_TAB_GLOBAL', options?.filters ?? [], options?.count ?? 5, cursor), toExecuteOptions(options));
    return extractSerpGroupSlice(res.raw.mergedData);
  }));
}

/** Searches groups filtered by a numeric `locationId` or resolved `locationQuery`. */
export async function searchGroupsByLocation(ctx: DomainContext, keyword: string, options: SearchGroupsByLocationOptions): Promise<PaginateCursorResult<GroupSearchResult>> {
  const cleanKeyword = requireNonEmpty(keyword, 'keyword');
  let locationId = options.locationId !== undefined ? requirePositiveId(options.locationId, 'locationId') : undefined;
  if (locationId === undefined) {
    const cleanQuery = requireNonEmpty(options.locationQuery ?? '', 'locationId or locationQuery');
    const locRes = await ctx.executor.execute<unknown>('groups.locationTypeahead', {
      params: { caller: 'PROFILE_ABOUT', country_filter: null, geocode_fallback: false, integration_strategy: 'STRING_MATCH', page_category: ['CITY', 'SUBCITY'], provider: 'HERE_THRIFT', query: cleanQuery, radius: null },
    }, toExecuteOptions(options));
    const edges = readPath(locRes.raw.mergedData, ['city_street_search.street_results.edges']);
    const pageId = readPath(Array.isArray(edges) ? edges[0] : undefined, ['node.page.id']);
    if (typeof pageId !== 'string' || pageId.trim().length === 0) {
      throw new MetaGraphError({ category: 'upstream', message: `Could not resolve location ID for '${cleanQuery}'` });
    }
    locationId = pageId.trim();
  }
  const filters = [JSON.stringify({ name: 'filter_groups_location', args: locationId })];
  let seq = 0;
  return paginateCursor(makeGroupPaginationArgs(options, (item) => item.id ?? `loc-${seq++}`, async (cursor) => {
    const res = await ctx.executor.execute<unknown>('groups.searchByLocation', buildGroupSearchVars(cleanKeyword, 'GROUPS_TAB_GLOBAL_GROUPS', filters, options.count ?? 5, cursor), toExecuteOptions(options));
    return extractSerpGroupSlice(res.raw.mergedData);
  }));
}

/** Lists suggested groups using cursor pagination. */
export function listGroupSuggestions(ctx: DomainContext, options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSuggestionEntry>> {
  return paginateGroupQuery(
    ctx, 'groups.listSuggestions', (cursor) => ({ count: 10, cursor: cursor ?? null, promotion_theme: null, scale: 1, source: null }),
    ['data.viewer.more_suggestions.discover_tab.units', 'data.viewer.more_suggestions'],
    (raw) => {
      if (!isRecord(raw)) return undefined;
      const groupRec = isRecord(raw['group']) ? raw['group'] : raw;
      const groupId = readString(groupRec, 'id')?.trim();
      if (!groupId) return undefined;
      const name = readString(groupRec, 'name');
      return { groupId, ...(name !== undefined ? { name } : {}), raw };
    },
    (item) => item.groupId, options,
  );
}
