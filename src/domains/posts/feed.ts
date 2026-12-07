import { randomUUID } from 'node:crypto';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import {
  extractConnection,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
  type DomainCallOptions,
  type DomainContext,
} from '../_shared/context.js';
import { extractFeedbackId } from '../_shared/feedback.js';
import { paginateCursor, type CursorPageResult } from '../_shared/pagination.js';
import type { FeedItem, FeedListResult, FeedSource, ListFeedInput } from './types.js';

interface FeedSourceDescriptor {
  readonly operationKey: string;
  readonly connectionPaths: readonly string[];
  readonly buildVariables: (input: ListFeedInput, cursor: string | null) => Record<string, unknown>;
}

function encodeCollectionToken(uid: string, collectionSuffix: string): string {
  return Buffer.from(`app_collection:${uid}:${collectionSuffix}`, 'utf8').toString('base64');
}

function buildSearchVariables(input: ListFeedInput, cursor: string | null, searchType: string): Record<string, unknown> {
  const keyword = requireNonEmpty(input.keyword ?? '', 'keyword');
  return {
    allow_streaming: false,
    args: {
      callsite: searchType === 'WATCH_TAB_GLOBAL' ? 'video_search' : 'global_search',
      context: { bsid: randomUUID(), tsid: String(Math.random()) },
      experience: { type: searchType },
      filters: input.filters ?? [],
      text: keyword,
    },
    count: input.count ?? 5,
    cursor,
    feedLocation: 'SEARCH',
    scale: 1,
    useDefaultActor: false,
    ...(input.targetId !== undefined ? { id: requirePositiveId(input.targetId, 'targetId') } : {}),
  };
}

const FEED_SOURCE_MAP: Readonly<Record<FeedSource, FeedSourceDescriptor>> = {
  news_feed: {
    operationKey: 'posts.newsFeed',
    connectionPaths: ['viewer.news_feed.stories', 'viewer.news_feed', 'node.feed'],
    buildVariables: (input, cursor) => ({
      RELAY_INCREMENTAL_DELIVERY: true,
      clientQueryId: String(Math.random()),
      count: input.count ?? 5,
      cursor,
      feedLocation: 'NEWSFEED',
      feedStyle: 'DEFAULT',
      orderby: ['TOP_STORIES'],
      recentVPVs: [2, 3, 4].map((vspos) => ({ client_vpv_token: String(Math.random()), evt: 'vpv', fetch_tracking: false, vspos })),
      scale: 1,
      useDefaultActor: false,
    }),
  },
  profile: {
    operationKey: 'posts.profileTimeline',
    connectionPaths: ['node.timeline_list_feed_units', 'node.feed'],
    buildVariables: (input, cursor) => ({
      count: input.count ?? 3,
      cursor,
      feedLocation: 'TIMELINE',
      omitPinnedPost: true,
      renderLocation: 'timeline',
      scale: 1,
      useDefaultActor: false,
      id: requirePositiveId(input.targetId ?? '', 'targetId'),
    }),
  },
  group: {
    operationKey: 'posts.groupTimeline',
    connectionPaths: ['node.group_feed', 'node.feed'],
    buildVariables: (input, cursor) => ({
      count: input.count ?? 3,
      cursor,
      feedLocation: 'GROUP',
      feedType: 'DISCUSSION',
      renderLocation: 'group',
      scale: 1,
      sortingSetting: 'TOP_POSTS',
      useDefaultActor: false,
      id: requirePositiveId(input.targetId ?? '', 'targetId'),
    }),
  },
  search_posts: {
    operationKey: 'posts.searchPosts',
    connectionPaths: ['serpResponse.results', 'search.results'],
    buildVariables: (input, cursor) => buildSearchVariables(input, cursor, 'GLOBAL_SEARCH'),
  },
  search_videos: {
    operationKey: 'posts.searchVideos',
    connectionPaths: ['serpResponse.results', 'search.results'],
    buildVariables: (input, cursor) => buildSearchVariables(input, cursor, 'WATCH_TAB_GLOBAL'),
  },
  search_profile_posts: {
    operationKey: 'posts.searchProfilePosts',
    connectionPaths: ['serpResponse.results', 'search.results'],
    buildVariables: (input, cursor) => buildSearchVariables(input, cursor, 'PROFILE_SEARCH'),
  },
  reels_feed: {
    operationKey: 'posts.reelsFeed',
    connectionPaths: ['viewer.reels_feed', 'viewer.short_reels'],
    buildVariables: (input, cursor) => ({
      count: input.count ?? 5,
      cursor,
      group_id_list: [],
      scale: 1,
      surface_type: 'FEED_VIDEO_DEEP_DIVE',
      useDefaultActor: false,
    }),
  },
  profile_reels: {
    operationKey: 'posts.profileReels',
    connectionPaths: ['node.pageItems', 'node.items'],
    buildVariables: (input, cursor) => ({
      count: input.count ?? 10,
      cursor,
      scale: 3,
      useDefaultActor: true,
      id: input.collectionToken ?? encodeCollectionToken(requirePositiveId(input.targetId ?? '', 'targetId'), '2305272732:1'),
    }),
  },
  profile_photos: {
    operationKey: 'posts.profilePhotos',
    connectionPaths: ['node.pageItems', 'node.items'],
    buildVariables: (input, cursor) => ({
      count: input.count ?? 8,
      cursor,
      scale: 1,
      id: input.collectionToken ?? encodeCollectionToken(requirePositiveId(input.targetId ?? '', 'targetId'), '2305272732:5'),
    }),
  },
  marketplace_search: {
    operationKey: 'misc.marketplaceSearch',
    connectionPaths: ['marketplace_search.feed_units', 'marketplace_search'],
    buildVariables: (input, cursor) => ({
      count: input.count ?? 24,
      cursor,
      params: {
        bqf: { callsite: 'COMMERCE_MARKETPLACE_WEB', query: requireNonEmpty(input.keyword ?? '', 'keyword') },
        browse_request_params: {
          filter_location_latitude: input.latitude ?? 0,
          filter_location_longitude: input.longitude ?? 0,
          filter_radius_km: input.radiusKm ?? 100,
        },
        custom_request_params: { search_vertical: 'C2C', surface: 'SEARCH' },
      },
      scale: 1,
    }),
  },
  activity_log: {
    operationKey: 'posts.activityLog',
    connectionPaths: ['viewer.activity_log_stories', 'node.activity_log_stories'],
    buildVariables: (input, cursor) => ({
      audience: null,
      category: 'MANAGEPOSTSPHOTOSANDVIDEOS',
      category_key: 'MANAGEPOSTSPHOTOSANDVIDEOS',
      count: input.count ?? 25,
      cursor,
      privacy: 'NONE',
      scale: 1,
      timeline_visibility: 'ALL',
      ...(input.targetId !== undefined ? { id: requirePositiveId(input.targetId, 'targetId') } : {}),
    }),
  },
};

function mapFeedNode(rawNode: unknown): FeedItem | undefined {
  if (!isRecord(rawNode)) return undefined;
  const node = isRecord(rawNode['profile_reel_node']) && isRecord(rawNode['profile_reel_node']['node'])
    ? rawNode['profile_reel_node']['node']
    : rawNode;
  const id =
    readString(node, 'post_id') ??
    readString(node, 'id') ??
    (isRecord(node['listing']) ? readString(node['listing'], 'id') : undefined) ??
    readString(node, 'story_id');
  if (id === undefined || id.trim().length === 0) return undefined;
  const feedbackId = extractFeedbackId(node);
  const actorObj = Array.isArray(node['actors']) && isRecord(node['actors'][0]) ? node['actors'][0] : undefined;
  const actorId = actorObj !== undefined ? readString(actorObj, 'id') : undefined;
  const actorName = actorObj !== undefined ? readString(actorObj, 'name') : undefined;
  const message =
    (isRecord(node['message']) ? readString(node['message'], 'text') : readString(node, 'message')) ??
    (isRecord(node['listing']) ? readString(node['listing'], 'marketplace_listing_title') : undefined);
  const permalink = readString(node, 'url') ?? readString(node, 'permalink_url') ?? readString(node, 'wwwURL');
  const createdAt = toFiniteNumber(node['creation_time']);
  return {
    id: id.trim(),
    ...(feedbackId !== undefined ? { feedbackId } : {}),
    ...(actorId !== undefined ? { actorId } : {}),
    ...(actorName !== undefined ? { actorName } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(permalink !== undefined ? { permalink } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    raw: node,
  };
}

function normalizeFeedPage(data: unknown, mergedData: Record<string, unknown>, paths: readonly string[]): CursorPageResult<FeedItem> {
  const fromMerged = extractConnection(mergedData, paths, mapFeedNode);
  const slice = fromMerged.items.length > 0 || fromMerged.hasNextPage
    ? fromMerged
    : isRecord(data)
      ? extractConnection({ root: data }, ['root'], mapFeedNode)
      : fromMerged;
  return {
    items: slice.items,
    hasNextPage: slice.hasNextPage,
    ...(slice.endCursor !== undefined ? { endCursor: slice.endCursor } : {}),
  };
}

/** Fetches paginated feed items from any supported `FeedSource` using `paginateCursor`. */
export async function listFeed(
  ctx: DomainContext,
  source: FeedSource,
  input: ListFeedInput = {},
  callOpts?: DomainCallOptions,
): Promise<FeedListResult> {
  const descriptor = FEED_SOURCE_MAP[source];
  const execOpts = toExecuteOptions(callOpts);
  return paginateCursor<FeedItem>({
    getId: (item) => item.id,
    ...(input.cursor !== undefined ? { initialCursor: input.cursor } : {}),
    ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
    ...(input.maxItems !== undefined ? { maxItems: input.maxItems } : {}),
    ...(input.delayMs !== undefined ? { delayMs: input.delayMs } : {}),
    ...(input.resetOnInvalidFirstCursor !== undefined ? { resetOnInvalidFirstCursor: input.resetOnInvalidFirstCursor } : {}),
    ...(callOpts?.signal !== undefined ? { signal: callOpts.signal } : {}),
    fetchPage: async (cursor) => {
      const variables = descriptor.buildVariables(input, cursor ?? null);
      const res = await ctx.executor.execute(descriptor.operationKey, variables, execOpts);
      return normalizeFeedPage(res.data, res.raw.mergedData, descriptor.connectionPaths);
    },
  });
}

/** Lists home news feed stories. */
export const listNewsFeed = (ctx: DomainContext, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'news_feed', input, callOpts);

/** Lists posts from a user or page profile timeline. */
export const listProfilePosts = (ctx: DomainContext, targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'profile', { ...input, targetId }, callOpts);

/** Lists posts from a group discussion feed. */
export const listGroupPosts = (ctx: DomainContext, groupId: string, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'group', { ...input, targetId: groupId }, callOpts);

/** Searches posts globally by keyword and optional filters. */
export const searchPosts = (ctx: DomainContext, keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'search_posts', { ...input, keyword }, callOpts);

/** Searches video posts globally by keyword. */
export const searchVideos = (ctx: DomainContext, keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'search_videos', { ...input, keyword }, callOpts);

/** Searches posts within a specific profile by keyword. */
export const searchProfilePosts = (
  ctx: DomainContext,
  targetId: string,
  keyword: string,
  input?: ListFeedInput,
  callOpts?: DomainCallOptions,
) => listFeed(ctx, 'search_profile_posts', { ...input, targetId, keyword }, callOpts);

/** Lists short-form reels from the reels feed. */
export const listReelsFeed = (ctx: DomainContext, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'reels_feed', input, callOpts);

/** Lists reels published on a profile or page. */
export const listProfileReels = (ctx: DomainContext, targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'profile_reels', { ...input, targetId }, callOpts);

/** Lists photos from a profile's photo collection. */
export const listProfilePhotos = (ctx: DomainContext, targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'profile_photos', { ...input, targetId }, callOpts);

/** Searches marketplace listings by keyword and optional coordinates. */
export const searchMarketplace = (ctx: DomainContext, keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'marketplace_search', { ...input, keyword }, callOpts);

/** Lists activity log posts for management and bulk cleanup actions. */
export const listActivityPosts = (ctx: DomainContext, input?: ListFeedInput, callOpts?: DomainCallOptions) =>
  listFeed(ctx, 'activity_log', input, callOpts);
