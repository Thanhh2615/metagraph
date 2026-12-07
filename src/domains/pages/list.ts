import { randomUUID } from 'node:crypto';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import {
  extractConnection,
  parseCompactCount,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
} from '../_shared/context.js';
import { paginateCursor, type CursorPageResult, type PaginateCursorResult } from '../_shared/pagination.js';
import type {
  PageAboutOptions,
  PageAdItem,
  PageAdSearchFilter,
  PageBasicInfo,
  PageBusinessInsightOptions,
  PageCategoryItem,
  PageCursorInput,
  PageSummary,
  PageVideoItem,
} from './types.js';

function readNestedUri(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const candidate = record[key];
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate;
    if (!isRecord(candidate)) continue;
    const uri = readString(candidate, 'uri') ?? readString(candidate, 'url');
    if (uri !== undefined) return uri;
  }
  return undefined;
}

function readNodeCount(node: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const direct = toFiniteNumber(node[key]);
    if (direct !== undefined) return Math.round(direct);
    const val = node[key];
    if (!isRecord(val)) continue;
    const nested = toFiniteNumber(val['count']) ?? toFiniteNumber(val['total_count']);
    if (nested !== undefined) return Math.round(nested);
    const text = readString(val, 'text');
    if (text !== undefined) return parseCompactCount(text);
  }
  return undefined;
}

function mapPageSummary(node: unknown): PageSummary | undefined {
  if (!isRecord(node)) return undefined;
  const profile = isRecord(node['profile']) ? node['profile'] : node;
  const id = readString(profile, 'id') ?? readString(node, 'id');
  if (id === undefined) return undefined;
  const name = readString(profile, 'name') ?? readString(node, 'name');
  const url = readNestedUri(profile, ['url', 'profile_url']);
  const avatarUrl = readNestedUri(profile, ['profile_picture', 'avatar', 'picture']);
  const category = readString(profile, 'category_name') ?? readString(profile, 'category');
  const delegatePageId = isRecord(profile['delegate_page']) ? readString(profile['delegate_page'], 'id') : undefined;
  const isVerified = typeof profile['is_verified'] === 'boolean' ? profile['is_verified'] : undefined;
  const followerCount = readNodeCount(profile, ['followers_count', 'follower_count', 'followers']);
  const likeCount = readNodeCount(profile, ['likers_count', 'like_count', 'page_likers']);
  return {
    id,
    ...(name !== undefined ? { name } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(avatarUrl !== undefined ? { avatarUrl } : {}),
    ...(category !== undefined ? { category } : {}),
    ...(delegatePageId !== undefined ? { delegatePageId } : {}),
    ...(isVerified !== undefined ? { isVerified } : {}),
    ...(followerCount !== undefined ? { followerCount } : {}),
    ...(likeCount !== undefined ? { likeCount } : {}),
    raw: node,
  };
}

function mapVideoItem(node: unknown): PageVideoItem | undefined {
  if (!isRecord(node)) return undefined;
  const id = readString(node, 'id');
  if (id === undefined) return undefined;
  const title = readString(node, 'title') ?? (isRecord(node['message']) ? readString(node['message'], 'text') : undefined);
  const url = readString(node, 'permalink_url') ?? readString(node, 'url');
  const durationMs = toFiniteNumber(node['playable_duration_in_ms']);
  const durationSeconds = durationMs !== undefined ? Math.round(durationMs / 1000) : toFiniteNumber(node['length_in_second']);
  const createdTime = toFiniteNumber(node['publish_time']) ?? toFiniteNumber(node['created_time']);
  return {
    id,
    ...(title !== undefined ? { title } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(createdTime !== undefined ? { createdTime } : {}),
    raw: node,
  };
}

function mapAdItem(node: unknown): PageAdItem | undefined {
  if (!isRecord(node)) return undefined;
  const snapshot = isRecord(node['snapshot']) ? node['snapshot'] : undefined;
  const adArchiveId = readString(node, 'ad_archive_id') ?? readString(node, 'id');
  if (adArchiveId === undefined) return undefined;
  const pageId = readString(node, 'page_id') ?? (snapshot !== undefined ? readString(snapshot, 'page_id') : undefined);
  const pageName = readString(node, 'page_name') ?? (snapshot !== undefined ? readString(snapshot, 'page_name') : undefined);
  const isActive = typeof node['is_active'] === 'boolean' ? node['is_active'] : undefined;
  return {
    id: adArchiveId,
    adArchiveId,
    ...(pageId !== undefined ? { pageId } : {}),
    ...(pageName !== undefined ? { pageName } : {}),
    ...(isActive !== undefined ? { isActive } : {}),
    raw: node,
  };
}

function mapCategoryItem(node: unknown): PageCategoryItem | undefined {
  if (!isRecord(node)) return undefined;
  const id = readString(node, 'id') ?? readString(node, 'category_id');
  const name = readString(node, 'name') ?? readString(node, 'label');
  return id !== undefined && name !== undefined ? { id, name, raw: node } : undefined;
}

function collectListItems<T>(rawValue: unknown, mapper: (item: unknown) => T | undefined): T[] {
  if (!Array.isArray(rawValue)) return [];
  const items: T[] = [];
  for (const entry of rawValue) {
    const mapped = mapper(entry);
    if (mapped !== undefined) items.push(mapped);
  }
  return items;
}

function extractConnSlice<T>(res: ExecutionResult, paths: readonly string[], mapper: (node: unknown) => T | undefined): CursorPageResult<T> {
  const fromMerged = extractConnection(res.raw.mergedData, paths, mapper);
  if (fromMerged.items.length > 0 || fromMerged.hasNextPage || fromMerged.endCursor !== undefined) return fromMerged;
  return isRecord(res.data) ? extractConnection({ root: res.data }, ['root'], mapper) : fromMerged;
}

function extractListItems<T>(res: ExecutionResult, paths: readonly string[], mapper: (node: unknown) => T | undefined): T[] {
  const conn = extractConnSlice(res, paths, mapper);
  if (conn.items.length > 0) return [...conn.items];
  if (Array.isArray(res.data)) return collectListItems(res.data, mapper);
  return collectListItems(readPath(res.raw.mergedData, paths), mapper);
}

function runPagedQuery<T extends { readonly id: string }>(
  input: PageCursorInput,
  callOpts: DomainCallOptions | undefined,
  fetchPage: (cursor: string | undefined) => Promise<CursorPageResult<T>>,
): Promise<PaginateCursorResult<T>> {
  return paginateCursor<T>({
    ...(input.cursor !== undefined ? { initialCursor: input.cursor } : {}),
    ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
    ...(input.maxItems !== undefined ? { maxItems: input.maxItems } : {}),
    ...(input.delayMs !== undefined ? { delayMs: input.delayMs } : {}),
    ...(callOpts?.signal !== undefined ? { signal: callOpts.signal } : {}),
    getId: (item) => item.id,
    fetchPage,
  });
}

async function execRaw(ctx: DomainContext, op: string, vars: Record<string, unknown>, callOpts?: DomainCallOptions): Promise<unknown> {
  const res = await ctx.executor.execute(op, vars, toExecuteOptions(callOpts));
  return res.data ?? res.raw.mergedData;
}

/** Lists active managed pages accessible to the current viewer. */
export async function listManagedPages(ctx: DomainContext, callOpts?: DomainCallOptions): Promise<PageSummary[]> {
  const res = await ctx.executor.execute('pages.listManaged', {}, toExecuteOptions(callOpts));
  return extractListItems(res, ['viewer.managed_profiles', 'managed_profiles'], mapPageSummary);
}

/** Cursor-paginates pages visible in the viewer's profile switcher. */
export async function listSwitcherPages(ctx: DomainContext, input: PageCursorInput = {}, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>> {
  const count = input.count ?? 10;
  return runPagedQuery(input, callOpts, async (cursor) => {
    const res = await ctx.executor.execute('pages.listSwitcher', { count, ...(cursor !== undefined ? { cursor } : {}) }, toExecuteOptions(callOpts));
    return extractConnSlice(res, ['viewer.actor.profiles', 'viewer.profiles', 'actor.profiles', 'profiles'], mapPageSummary);
  });
}

function extractSearchPageItems(res: ExecutionResult): CursorPageResult<PageSummary> {
  const conn = extractConnSlice(res, ['serpResponse.results', 'search.results', 'results'], mapPageSummary);
  if (conn.items.length > 0) return conn;
  const rawConn = readPath(res.raw.mergedData, ['serpResponse.results', 'search.results', 'results']) ?? res.data;
  if (!isRecord(rawConn) || !Array.isArray(rawConn['edges'])) return conn;
  const items: PageSummary[] = [];
  for (const edge of rawConn['edges']) {
    if (!isRecord(edge)) continue;
    const strat = isRecord(edge['relay_rendering_strategy'])
      ? edge['relay_rendering_strategy']
      : isRecord(edge['rendering_strategy'])
        ? edge['rendering_strategy']
        : undefined;
    const vm = strat !== undefined ? strat['view_model'] : edge['node'];
    const mapped = mapPageSummary(vm);
    if (mapped !== undefined) items.push(mapped);
  }
  return { ...conn, items };
}

/** Searches public pages by keyword with per-invocation session/trace identifiers. */
export async function searchPages(ctx: DomainContext, keyword: string, input: PageCursorInput = {}, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageSummary>> {
  const cleanKeyword = requireNonEmpty(keyword, 'keyword');
  const count = input.count ?? 5;
  const bsid = randomUUID();
  const tsid = `0.${randomUUID().replace(/-/g, '').slice(0, 16)}`;
  return runPagedQuery(input, callOpts, async (cursor) => {
    const res = await ctx.executor.execute('pages.searchByKeyword', { count, bsid, tsid, query: cleanKeyword, search_filter: 'pages', ...(cursor !== undefined ? { cursor } : {}) }, toExecuteOptions(callOpts));
    return extractSearchPageItems(res);
  });
}

/** Cursor-paginates videos published on a target page channel. */
export async function listPageVideos(ctx: DomainContext, pageId: string, input: PageCursorInput = {}, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageVideoItem>> {
  const id = requirePositiveId(pageId, 'pageId');
  const count = input.count ?? 10;
  return runPagedQuery(input, callOpts, async (cursor) => {
    const res = await ctx.executor.execute('pages.listVideos', { id, count, ...(cursor !== undefined ? { cursor } : {}) }, toExecuteOptions(callOpts));
    return extractConnSlice(res, ['node.all_videos', 'node.videos', 'all_videos'], mapVideoItem);
  });
}

/** Searches the Ad Library archive with keyword, page IDs, and country filters. */
export async function searchPageAds(ctx: DomainContext, filter: PageAdSearchFilter = {}, input: PageCursorInput = {}, callOpts?: DomainCallOptions): Promise<PaginateCursorResult<PageAdItem>> {
  const sessionID = filter.sessionId ?? randomUUID();
  const countries = filter.countries ?? ['ALL'];
  return runPagedQuery(input, callOpts, async (cursor) => {
    const res = await ctx.executor.execute('pages.searchAds', {
      queryString: filter.keyword ?? '',
      countries,
      activeStatus: filter.activeStatus ?? 'ALL',
      mediaType: filter.mediaType ?? 'ALL',
      adType: filter.adType ?? 'ALL',
      sessionID,
      ...(filter.pageIds !== undefined ? { viewAllPageIDs: filter.pageIds } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    }, toExecuteOptions(callOpts));
    return extractConnSlice(res, ['ad_library_main.search_results_connection', 'search_results'], mapAdItem);
  });
}

/** Lists deactivated/archived pages available for reactivation. */
export async function listDeactivatedPages(ctx: DomainContext, callOpts?: DomainCallOptions): Promise<PageSummary[]> {
  const res = await ctx.executor.execute('pages.listDeactivated', {}, toExecuteOptions(callOpts));
  return extractListItems(res, ['viewer.deactivated_profiles.deactivated', 'viewer.deactivated_profiles', 'deactivated_profiles'], mapPageSummary);
}

/** Searches page categories matching a query substring. */
export async function searchPageCategories(ctx: DomainContext, query: string, callOpts?: DomainCallOptions): Promise<PageCategoryItem[]> {
  const res = await ctx.executor.execute('pages.searchCategories', { query: requireNonEmpty(query, 'query') }, toExecuteOptions(callOpts));
  return extractListItems(res, ['categories', 'viewer.categories'], mapCategoryItem);
}

/** Fetches basic header and metric metadata for a single page ID. */
export async function getPageBasicInfo(ctx: DomainContext, pageId: string, callOpts?: DomainCallOptions): Promise<PageBasicInfo> {
  const cleanPageId = requirePositiveId(pageId, 'pageId');
  const res = await ctx.executor.execute('pages.getBasicInfo', { id: cleanPageId }, toExecuteOptions(callOpts));
  const node = res.data ?? readPath(res.raw.mergedData, ['node', 'profile']) ?? res.raw.mergedData;
  return mapPageSummary(node) ?? { id: cleanPageId, raw: node };
}

/** Fetches the About app section payload for a target page. */
export async function getPageAbout(ctx: DomainContext, pageId: string, options: PageAboutOptions = {}, callOpts?: DomainCallOptions): Promise<unknown> {
  return execRaw(ctx, 'pages.getAboutSection', {
    id: requirePositiveId(pageId, 'pageId'),
    ...(options.collectionToken !== undefined ? { collectionToken: options.collectionToken } : {}),
    ...(options.appSectionToken !== undefined ? { appSectionToken: options.appSectionToken } : {}),
  }, callOpts);
}

/** Fetches timeline intro metadata for a target page. */
export async function getPageTimelineIntro(ctx: DomainContext, pageId: string, callOpts?: DomainCallOptions): Promise<unknown> {
  return execRaw(ctx, 'pages.getTimelineIntro', { id: requirePositiveId(pageId, 'pageId') }, callOpts);
}

/** Fetches Page Transparency dialog metadata for a delegate page ID. */
export async function getPageTransparency(ctx: DomainContext, delegatePageId: string, callOpts?: DomainCallOptions): Promise<unknown> {
  return execRaw(ctx, 'pages.getTransparency', { pageID: requirePositiveId(delegatePageId, 'delegatePageId') }, callOpts);
}

/** Fetches a single business insight metric for a delegate page ID. */
export async function getPageBusinessInsight(
  ctx: DomainContext,
  delegatePageId: string,
  event: string,
  tofuMetric: string,
  options: PageBusinessInsightOptions = {},
  callOpts?: DomainCallOptions,
): Promise<unknown> {
  return execRaw(ctx, 'pages.getBusinessInsight', {
    pageID: requirePositiveId(delegatePageId, 'delegatePageId'),
    event: requireNonEmpty(event, 'event'),
    tofuMetric: requireNonEmpty(tofuMetric, 'tofuMetric'),
    ...(options.timeframe !== undefined ? { timeframe: options.timeframe } : {}),
    ...(options.time !== undefined ? { time: options.time } : {}),
    ...(options.preset !== undefined ? { preset: options.preset } : {}),
  }, callOpts);
}

/** Fetches professional dashboard insight metrics for the active or target page. */
export async function getPageDashboardInsights(ctx: DomainContext, pageId?: string, callOpts?: DomainCallOptions): Promise<unknown> {
  const cleanId = pageId !== undefined ? requirePositiveId(pageId, 'pageId') : undefined;
  return execRaw(ctx, 'pages.getDashboardInsights', cleanId !== undefined ? { pageID: cleanId } : {}, callOpts);
}
