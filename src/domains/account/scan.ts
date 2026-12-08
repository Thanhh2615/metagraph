import { MetaGraphError } from '../../core/protocol/errors.js';
import { parseJsonSafeBigInt } from '../../core/protocol/json-scanner.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type DomainCallOptions,
  type DomainContext,
  extractConnection,
  followHttpRedirects,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
} from '../_shared/context.js';
import { paginateCursor, type PaginateCursorResult } from '../_shared/pagination.js';
import { getBulkRouteTokens, resolveActorId } from './profile.js';
import type {
  BasicFriendEntry,
  BulkRouteTokenOptions,
  OwnedPageEntry,
  ProfileCollectionKind,
  ProfileImageEntry,
  ResolvedEntityResult,
  ScanPaginationOptions,
} from './types.js';

const POSITIVE_ID_PATTERN = /^[1-9]\d*$/;
const SHARE_PATH_PATTERN = /\/share\/(?:r|p|v)\/[^/?#]+/i;
const COLLECTION_SUFFIX_MAP: Readonly<Record<ProfileCollectionKind, string>> = {
  reels: 'owner_reels/',
  groups: 'groups_member/',
  followers: 'followers/',
  friends: 'friends_all/',
  following: 'following/',
  basic_info: 'about_contact_and_basic_info/',
  photos: 'photos_by',
};

/** Resolves the collection token for standard profile tabs (`followers`, `following`, `friends`, `photos`, etc.). */
export async function getCollectionToken(
  ctx: DomainContext,
  uid: string,
  kind: ProfileCollectionKind,
  options?: BulkRouteTokenOptions,
): Promise<string | undefined> {
  const link = `/${requirePositiveId(uid, 'uid')}/${COLLECTION_SUFFIX_MAP[kind]}`;
  const token = (await getBulkRouteTokens(ctx, [link], options))[link]?.collectionToken;
  return token && token.length > 0 ? token : undefined;
}

function makePaginationArgs<T>(
  options: ScanPaginationOptions | undefined,
  getId: (item: T) => string,
  fetchPage: (cursor: string | undefined) => Promise<{
    readonly items: readonly T[];
    readonly hasNextPage: boolean;
    readonly endCursor?: string;
  }>,
) {
  return {
    getId,
    fetchPage,
    ...(options?.cursor !== undefined ? { initialCursor: options.cursor } : {}),
    ...(options?.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    ...(options?.maxItems !== undefined ? { maxItems: options.maxItems } : {}),
    ...(options?.delayMs !== undefined ? { delayMs: options.delayMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  };
}

function readNodeId(node: Record<string, unknown>, fallbackPrefix: string, index: number): string {
  return readString(node, 'id') ?? readString(node, 'pageId') ?? `${fallbackPrefix}-${index}`;
}

/** Searches user profiles by keyword using bounded cursor pagination. */
export async function searchProfiles(
  ctx: DomainContext,
  keyword: string,
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<Record<string, unknown>>> {
  const cleanKeyword = requireNonEmpty(keyword, 'keyword');
  let itemSeq = 0;
  return paginateCursor(
    makePaginationArgs(
      options,
      (item) => readNodeId(item, 'search', itemSeq++),
      async (cursor) => {
        const res = await ctx.executor.execute<unknown>(
          'account.searchProfiles',
          {
            allow_streaming: false,
            args: {
              callsite: 'GLOBAL_SEARCH',
              config: {
                exact_match: false,
                high_confidence_config: null,
                intercept_config: null,
                sts_disambiguation: null,
                watch_config: null,
              },
              experience: {
                client_defined_experiences: [],
                encoded_server_defined_params: null,
                item_id: null,
                type: 'PEOPLE_TAB',
              },
              filters: [],
              text: cleanKeyword,
            },
            count: 5,
            cursor: cursor ?? null,
            feedLocation: 'SEARCH',
            feedbackSource: 23,
            fetch_filters: true,
            focusCommentID: null,
            locale: null,
            privacySelectorRenderLocation: 'STREAM',
            renderLocation: 'search_results_page',
            scale: 1,
            stream_initial_count: 0,
            useDefaultActor: false,
          },
          toExecuteOptions(options),
        );
        const resultObj = readPath(res.raw.mergedData, ['serpResponse.results']) ?? res.data;
        const rec = isRecord(resultObj) ? resultObj : {};
        const edges = Array.isArray(rec['edges']) ? rec['edges'] : [];
        const items: Record<string, unknown>[] = [];
        for (const edge of edges) {
          if (!isRecord(edge)) continue;
          const candidate = isRecord(edge['relay_rendering_strategy'])
            ? edge['relay_rendering_strategy']
            : isRecord(edge['node'])
              ? edge['node']
              : undefined;
          if (candidate !== undefined) items.push(candidate);
        }
        const pageInfo = isRecord(rec['page_info']) ? rec['page_info'] : {};
        const endCursor = readString(pageInfo, 'end_cursor');
        return {
          items,
          hasNextPage: pageInfo['has_next_page'] === true,
          ...(endCursor !== undefined ? { endCursor } : {}),
        };
      },
    ),
  );
}

async function scanCollectionNodes(
  ctx: DomainContext,
  uid: string,
  opKey: string,
  collectionKind: 'followers' | 'following' | 'friends',
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<Record<string, unknown>>> {
  const cleanUid = requirePositiveId(uid, 'uid');
  const token =
    options?.collectionToken ?? (await getCollectionToken(ctx, cleanUid, collectionKind, options));
  if (!token) {
    throw new MetaGraphError({
      category: 'upstream',
      message: `Collection token unavailable for '${collectionKind}'`,
    });
  }
  let seq = 0;
  return paginateCursor(
    makePaginationArgs(
      options,
      (item) => readNodeId(item, collectionKind, seq++),
      async (cursor) => {
        const res = await ctx.executor.execute<unknown>(
          opKey,
          { count: 8, cursor: cursor ?? null, scale: 2, search: options?.search ?? null, id: token },
          toExecuteOptions(options),
        );
        return extractConnection(
          { data: res.raw.mergedData, pageItems: res.data },
          ['data.node.pageItems', 'pageItems'],
        );
      },
    ),
  );
}

/** Lists profile followers using bulk route collection token discovery and cursor pagination. */
export function listProfileFollowers(
  ctx: DomainContext,
  uid: string,
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<Record<string, unknown>>> {
  return scanCollectionNodes(ctx, uid, 'account.listFollowers', 'followers', options);
}

/** Lists accounts followed by a profile using cursor pagination. */
export function listProfileFollowing(
  ctx: DomainContext,
  uid: string,
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<Record<string, unknown>>> {
  return scanCollectionNodes(ctx, uid, 'account.listFollowing', 'following', options);
}

/** Lists a profile's friends filtered by optional search query using cursor pagination. */
export function listProfileFriends(
  ctx: DomainContext,
  uid: string,
  search?: string,
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<Record<string, unknown>>> {
  return scanCollectionNodes(ctx, uid, 'account.listFriends', 'friends', {
    ...options,
    ...(search !== undefined ? { search } : {}),
  });
}

/** Lists photos uploaded by `uid` using collection token discovery and cursor pagination. */
export async function listProfilePhotos(
  ctx: DomainContext,
  uid: string,
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<ProfileImageEntry>> {
  const cleanUid = requirePositiveId(uid, 'uid');
  const token = options?.collectionToken ?? (await getCollectionToken(ctx, cleanUid, 'photos', options));
  if (!token) {
    throw new MetaGraphError({
      category: 'upstream',
      message: 'Collection token unavailable for profile photos',
    });
  }
  return paginateCursor(
    makePaginationArgs(
      options,
      (item) => item.id,
      async (cursor) => {
        const res = await ctx.executor.execute<unknown>(
          'account.listProfilePhotos',
          { count: 8, cursor: cursor ?? null, scale: 1, id: token },
          toExecuteOptions(options),
        );
        return extractConnection(
          { data: res.raw.mergedData, pageItems: res.data },
          ['data.node.pageItems', 'pageItems'],
          (node) => {
            if (!isRecord(node)) return undefined;
            const inner = isRecord(node['node']) ? node['node'] : node;
            const id = readString(inner, 'id');
            const viewerImg = inner['viewer_image'];
            const uri = isRecord(viewerImg) ? readString(viewerImg, 'uri') : readString(inner, 'uri');
            return id !== undefined && uri !== undefined ? { id, uri } : undefined;
          },
        );
      },
    ),
  );
}

/** Lists owned pages for the active account using cursor pagination. */
export async function listOwnedPages(
  ctx: DomainContext,
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<OwnedPageEntry>> {
  return paginateCursor(
    makePaginationArgs(
      options,
      (item) => item.pageId,
      async (cursor) => {
        const res = await ctx.executor.execute<unknown>(
          'account.listOwnedPages',
          { count: 10, cursor: cursor ?? null, scale: 1 },
          toExecuteOptions(options),
        );
        return extractConnection(
          { data: res.raw.mergedData, conn: res.data },
          ['data.viewer.actor.additional_profiles_with_biz_tools', 'conn'],
          (node) => {
            if (!isRecord(node)) return undefined;
            const rawPlus = node['if_viewer_can_login_as_profile_plus'];
            const profilePlus = isRecord(rawPlus) ? rawPlus : undefined;
            const pageId =
              (profilePlus !== undefined ? readString(profilePlus, 'id') : undefined) ??
              readString(node, 'id');
            if (pageId === undefined) return undefined;
            const pic = node['profile_picture'];
            const avatarUrl = isRecord(pic) ? readString(pic, 'uri') : undefined;
            const delegatePageId = readString(node, 'delegate_page_id');
            return {
              pageId,
              name: readString(node, 'name') ?? '',
              ...(avatarUrl !== undefined ? { avatarUrl } : {}),
              ...(delegatePageId !== undefined ? { delegatePageId } : {}),
              raw: node,
            };
          },
        );
      },
    ),
  );
}

/** Lists basic friend entries for the active or specified user ID. */
export async function listAccountFriends(
  ctx: DomainContext,
  uid?: string,
  options?: ScanPaginationOptions,
): Promise<PaginateCursorResult<BasicFriendEntry>> {
  const targetUid = uid !== undefined ? requirePositiveId(uid, 'uid') : resolveActorId(ctx, options);
  return paginateCursor(
    makePaginationArgs(
      options,
      (item) => item.id,
      async () => {
        const res = await ctx.executor.execute<unknown>(
          'account.listAccountFriends',
          { userID: targetUid },
          toExecuteOptions(options),
        );
        return extractConnection(
          { data: res.raw.mergedData, friends: res.data },
          ['data.user.friends', 'friends'],
          (node) => {
            if (!isRecord(node)) return undefined;
            const id = readString(node, 'id');
            if (id === undefined) return undefined;
            const url = readString(node, 'url');
            return {
              id,
              name: readString(node, 'name') ?? '',
              ...(url !== undefined ? { url } : {}),
              raw: node,
            };
          },
        );
      },
    ),
  );
}

function parseScrapeJson(raw: string): unknown {
  try {
    return parseJsonSafeBigInt(raw);
  } catch {
    return undefined;
  }
}

/** Follows HTTP 3xx redirects manually up to `maxHops` via `HEAD` with transient retries. */
export function resolveRedirectUrl(
  ctx: DomainContext,
  url: string,
  options?: { readonly maxHops?: number; readonly timeoutMs?: number; readonly signal?: AbortSignal },
): Promise<string> {
  return followHttpRedirects(ctx, url, { ...options, fallbackToGet: false });
}

function extractDirectNumericId(urlStr: string): string | undefined {
  const trimmed = urlStr.trim();
  const matched =
    /\/reel\/([1-9]\d*)(?:\/|\?|#|$)/i.exec(trimmed)?.[1] ??
    /[?&](?:story_id|item_id|v)=([1-9]\d*)(?:&|#|$)/.exec(trimmed)?.[1] ??
    /[?&]id=([1-9]\d*)(?:&|#|$)/.exec(trimmed)?.[1] ??
    /\/(?:posts|permalink|videos)\/([1-9]\d*)(?:\/|\?|#|$)/i.exec(trimmed)?.[1];
  if (matched !== undefined) return matched;
  try {
    const tail = new URL(trimmed).pathname.split('/').filter(Boolean).pop();
    return tail !== undefined && POSITIVE_ID_PATTERN.test(tail) ? tail : undefined;
  } catch {
    return undefined;
  }
}

/** Resolves an entity ID from a URL via direct parsing, HTTP redirects, or GraphQL link preview. */
export async function resolveEntityIdFromUrl(
  ctx: DomainContext,
  link: string,
  options?: DomainCallOptions,
): Promise<ResolvedEntityResult> {
  const cleanLink = requireNonEmpty(link, 'link');
  const direct = extractDirectNumericId(cleanLink);
  if (direct !== undefined) return { id: direct, source: 'direct_url', resolvedUrl: cleanLink };

  let resolvedUrl = cleanLink;
  if (SHARE_PATH_PATTERN.test(cleanLink) && ctx.http !== undefined) {
    resolvedUrl = await resolveRedirectUrl(ctx, cleanLink, {
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    });
    const fromRedirect = extractDirectNumericId(resolvedUrl);
    if (fromRedirect !== undefined) return { id: fromRedirect, source: 'redirect', resolvedUrl };
  }

  const res = await ctx.executor.execute<unknown>(
    'account.resolveLinkEntity',
    {
      feedLocation: 'FEED_COMPOSER',
      focusCommentID: null,
      params: { url: resolvedUrl },
      privacySelectorRenderLocation: 'WEB_COMPOSER',
      renderLocation: 'composer_preview',
      scale: 1,
      useDefaultActor: false,
    },
    toExecuteOptions(options),
  );
  const scrapeRaw =
    readPath(res.data, ['share_scrape_data']) ??
    readPath(res.raw.mergedData, ['link_preview.share_scrape_data']);
  if (typeof scrapeRaw === 'string' && scrapeRaw.trim().length > 0) {
    const parsed = parseScrapeJson(scrapeRaw);
    const params = isRecord(parsed) && Array.isArray(parsed['share_params']) ? parsed['share_params'] : [];
    const candidate = params[0] !== undefined ? String(params[0]).trim() : '';
    if (POSITIVE_ID_PATTERN.test(candidate)) {
      return { id: candidate, source: 'graphql', resolvedUrl };
    }
  }
  throw new MetaGraphError({
    category: 'upstream',
    message: `Could not resolve entity ID for URL '${cleanLink}'`,
  });
}

/** Resolves a post ID from a shareable post URL via `account.shareSheetPreview`. */
export async function getPostIdFromUrl(
  ctx: DomainContext,
  url: string,
  options?: DomainCallOptions,
): Promise<string | null> {
  const cleanUrl = requireNonEmpty(url, 'url');
  const res = await ctx.executor.execute<unknown>(
    'account.shareSheetPreview',
    {
      feedLocation: 'NEWSFEED',
      hasParentStory: true,
      isComposerDisabled: false,
      isLinkSharingEnabled: true,
      isShareToFeedDisabled: false,
      scale: 1,
      shareableParams: { url: cleanUrl },
      storyParams: { url: cleanUrl },
    },
    toExecuteOptions(options),
  );
  const postId =
    readPath(res.data, ['story.post_id']) ??
    readPath(res.raw.mergedData, ['link_preview.story.post_id']);
  return typeof postId === 'string' && postId.length > 0 ? postId : null;
}
