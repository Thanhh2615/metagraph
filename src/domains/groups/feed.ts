import { randomUUID } from 'node:crypto';
import { MetaGraphError } from '../../core/protocol/errors.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type ConnectionSlice, type DomainCallOptions, type DomainContext,
  readPath, requireNonEmpty, requirePositiveId, toExecuteOptions,
} from '../_shared/context.js';
import { paginateCursor, type PaginateCursorResult } from '../_shared/pagination.js';
import { createClientMutationId, spinText } from '../_shared/text.js';
import { makeGroupPaginationArgs, resolveGroupsActorId } from './info.js';
import type {
  CrossGroupFeedItem, GroupFeedPageResult, GroupFeedSort, GroupMediaAttachmentInput,
  GroupSchedulePostMessage, GroupsPaginationOptions, ListGroupFeedOptions,
  ScheduleGroupPostInput, ScheduleGroupPostResult, SearchGroupPostsOptions,
} from './types.js';

const POSITIVE_ID_PATTERN = /^[1-9]\d*$/;
const MAX_GROUP_FEED_PAGES = 100;

interface FeedParseState {
  root?: 'node' | 'node_v2';
  pageInfo?: Record<string, unknown>;
}

function addVerifiedStoryPost(posts: Map<string, Record<string, unknown>>, rawNode: unknown): void {
  if (!isRecord(rawNode)) return;
  const postId = readString(rawNode, 'post_id');
  if (rawNode['__typename'] === 'Story' && postId !== undefined && POSITIVE_ID_PATTERN.test(postId)) {
    posts.set(postId, rawNode);
  }
}

function processRootFeedFrame(
  data: Record<string, unknown> | undefined,
  groupId: string,
  state: FeedParseState,
  edges: Record<string, unknown>[],
  posts: Map<string, Record<string, unknown>>,
): void {
  const hasNode = data !== undefined && data['node'] !== undefined && data['node'] !== null;
  const rawNode = data !== undefined ? (data['node'] ?? data['node_v2']) : undefined;
  const node = isRecord(rawNode) ? rawNode : undefined;
  const feed = node !== undefined && isRecord(node['group_feed']) ? node['group_feed'] : undefined;
  if (node === undefined || node['id'] !== groupId || feed === undefined || !Array.isArray(feed['edges'])) {
    throw new MetaGraphError({ category: 'upstream', message: 'Group feed response does not match target group' });
  }
  state.root = hasNode ? 'node' : 'node_v2';
  for (const entry of feed['edges']) {
    if (!isRecord(entry)) throw new MetaGraphError({ category: 'parse', message: 'Malformed group feed edge' });
    edges.push(entry);
    addVerifiedStoryPost(posts, entry['node']);
  }
  if (feed['page_info'] !== undefined && feed['page_info'] !== null) {
    if (!isRecord(feed['page_info'])) throw new MetaGraphError({ category: 'parse', message: 'Malformed group feed page info' });
    state.pageInfo = feed['page_info'];
  }
}

function processStreamFeedFrame(
  path: readonly unknown[],
  data: Record<string, unknown> | undefined,
  state: FeedParseState,
  edges: Record<string, unknown>[],
  posts: Map<string, Record<string, unknown>>,
): void {
  if (state.root === undefined || path[0] !== state.root || path[1] !== 'group_feed') return;
  if (path.length === 2 && data?.['page_info'] !== undefined && data['page_info'] !== null) {
    if (!isRecord(data['page_info'])) throw new MetaGraphError({ category: 'parse', message: 'Malformed group feed page info' });
    state.pageInfo = data['page_info'];
  }
  const index = path[3];
  if (path[2] !== 'edges' || typeof index !== 'number' || !Number.isInteger(index) || index < 0) return;
  if (path.length === 4 && data !== undefined) { edges.push(data); addVerifiedStoryPost(posts, data['node']); }
  if (path.length === 5 && path[4] === 'node') addVerifiedStoryPost(posts, data);
}

function finalizeFeedPagination(state: FeedParseState, edges: readonly Record<string, unknown>[], posts: Map<string, Record<string, unknown>>): GroupFeedPageResult {
  const items = [...posts.values()];
  if (state.pageInfo !== undefined) {
    const hasNext = state.pageInfo['has_next_page'];
    if (typeof hasNext !== 'boolean') throw new MetaGraphError({ category: 'parse', message: 'Malformed group feed pagination' });
    if (!hasNext) return { items, hasNextPage: false };
    const endCursor = readString(state.pageInfo, 'end_cursor')?.trim();
    if (!endCursor) throw new MetaGraphError({ category: 'parse', message: 'Group feed next page cursor is missing' });
    return { items, hasNextPage: true, endCursor };
  }
  const lastEdge = edges[edges.length - 1];
  const fallbackCursor = lastEdge !== undefined ? readString(lastEdge, 'cursor')?.trim() : undefined;
  return fallbackCursor ? { items, hasNextPage: true, endCursor: fallbackCursor } : { items, hasNextPage: false };
}

/** Parses streamed or merged Relay group feed frames while enforcing target identity and cursor contracts. */
export function parseGroupFeedPage(response: unknown, groupId: string): GroupFeedPageResult {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const frames = Array.isArray(response)
    ? response
    : isRecord(response) && Array.isArray(response['frames']) ? response['frames'] : [response];
  const state: FeedParseState = {};
  const edges: Record<string, unknown>[] = [];
  const posts = new Map<string, Record<string, unknown>>();
  for (const rawFrame of frames) {
    if (!isRecord(rawFrame)) throw new MetaGraphError({ category: 'parse', message: 'Malformed group feed response' });
    const errs = rawFrame['errors'];
    if (errs !== undefined && errs !== null && (!Array.isArray(errs) || errs.length > 0)) {
      throw new MetaGraphError({ category: 'upstream', message: 'Group feed query returned errors' });
    }
    const data = isRecord(rawFrame['data']) ? rawFrame['data'] : undefined;
    if (rawFrame['path'] === undefined || rawFrame['path'] === null) { processRootFeedFrame(data, cleanGroupId, state, edges, posts); continue; }
    if (Array.isArray(rawFrame['path'])) processStreamFeedFrame(rawFrame['path'], data, state, edges, posts);
  }
  if (state.root === undefined) throw new MetaGraphError({ category: 'parse', message: 'Group feed root is missing' });
  return finalizeFeedPagination(state, edges, posts);
}

/** Lists group feed posts with 100-page hard cap and single page-1 `invalid_cursor` reset. */
export function listGroupFeed(ctx: DomainContext, groupId: string, options?: ListGroupFeedOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const sort: GroupFeedSort = options?.sort ?? 'TOP_POSTS';
  const count = options?.count ?? 3;
  const boundedPages = options?.maxPages !== undefined ? Math.min(options.maxPages, MAX_GROUP_FEED_PAGES) : MAX_GROUP_FEED_PAGES;
  const boundedOptions: GroupsPaginationOptions = { ...options, maxPages: boundedPages };

  return paginateCursor(
    makeGroupPaginationArgs(
      boundedOptions,
      (post) => String(post['post_id'] ?? post['id'] ?? ''),
      async (cursor) => {
        const res = await ctx.executor.execute<unknown>(
          'groups.listFeed',
          {
            count, cursor: cursor ?? null, feedLocation: 'GROUP', feedType: 'DISCUSSION', feedbackSource: 0,
            filterTopicId: null, focusCommentID: null, id: cleanGroupId, privacySelectorRenderLocation: 'STREAM',
            referringStoryRenderLocation: null, renderLocation: 'group', scale: 1, sortingSetting: sort,
            stream_initial_count: 1, useDefaultActor: false, youthIntegrityHostID: cleanGroupId,
          },
          toExecuteOptions(options),
        );
        return parseGroupFeedPage(res.raw.frames.length > 0 ? res.raw.frames : { data: res.raw.mergedData }, cleanGroupId);
      },
      true,
    ),
  );
}

function mapCrossGroupEdge(edge: unknown, nextFallbackId: () => string): CrossGroupFeedItem | undefined {
  if (!isRecord(edge) || !isRecord(edge['node'])) return undefined;
  const node = edge['node'];
  const postId = readString(node, 'post_id');
  const id = readString(node, 'id') ?? postId ?? nextFallbackId();
  const text = readPath(node, ['message.text', 'story.message.text']);
  const groupObj = readPath(node, ['to', 'group']);
  const groupId = isRecord(groupObj) ? readString(groupObj, 'id') : undefined;
  const groupName = isRecord(groupObj) ? readString(groupObj, 'name') : undefined;
  const group = isRecord(groupObj)
    ? { ...(groupId !== undefined ? { id: groupId } : {}), ...(groupName !== undefined ? { name: groupName } : {}) }
    : undefined;
  return {
    id,
    ...(postId !== undefined ? { postId } : {}),
    ...(typeof text === 'string' ? { text } : {}),
    ...(group !== undefined ? { group } : {}),
    raw: node,
  };
}

/** Lists posts from the active user's cross-group feed. */
export function listCrossGroupFeed(ctx: DomainContext, options?: GroupsPaginationOptions): Promise<PaginateCursorResult<CrossGroupFeedItem>> {
  let seq = 0;
  return paginateCursor(
    makeGroupPaginationArgs(options, (item) => item.id, async (cursor) => {
      const res = await ctx.executor.execute<unknown>(
        'groups.listCrossGroupFeed',
        {
          count: 5, cursor: cursor ?? null, feedLocation: 'GROUP', feedbackSource: 69, focusCommentID: null,
          privacySelectorRenderLocation: 'STREAM', renderLocation: 'groups_tab', scale: 1, useDefaultActor: false,
        },
        toExecuteOptions(options),
      );
      const feed = readPath(res.raw.mergedData, ['viewer.groups_tab.cross_group_feed']);
      if (!isRecord(feed)) return { items: [], hasNextPage: false };
      const rawEdges = Array.isArray(feed['edges']) ? feed['edges'] : [];
      const items = rawEdges.map((edge) => mapCrossGroupEdge(edge, () => `cross-${seq++}`)).filter((item): item is CrossGroupFeedItem => item !== undefined);
      const pageInfo = isRecord(feed['page_info']) ? feed['page_info'] : undefined;
      const lastEdge = rawEdges[rawEdges.length - 1];
      const endCursor = pageInfo !== undefined ? readString(pageInfo, 'end_cursor')?.trim() : isRecord(lastEdge) ? readString(lastEdge, 'cursor')?.trim() : undefined;
      const hasNextPage = pageInfo !== undefined ? pageInfo['has_next_page'] === true : Boolean(endCursor);
      return { items, hasNextPage, ...(endCursor ? { endCursor } : {}) };
    }),
  );
}

function extractScopedPostsSlice(mergedData: unknown): ConnectionSlice<Record<string, unknown>> {
  const conn = readPath(mergedData, ['serpResponse.results', 'search_results']);
  if (!isRecord(conn)) return { items: [], hasNextPage: false };
  const rawEdges = Array.isArray(conn['edges']) ? conn['edges'] : [];
  const items: Record<string, unknown>[] = [];
  for (const edge of rawEdges) {
    const story = readPath(edge, ['relay_rendering_strategy.view_model.click_model.story', 'rendering_strategy.view_model.click_model.story']);
    if (isRecord(story)) items.push(story);
  }
  const pageInfo = isRecord(conn['page_info']) ? conn['page_info'] : undefined;
  const endCursor = pageInfo !== undefined ? readString(pageInfo, 'end_cursor')?.trim() : undefined;
  return { items, hasNextPage: pageInfo?.['has_next_page'] === true, ...(endCursor ? { endCursor } : {}) };
}

/** Searches posts inside `groupId` by keyword with optional `recentOnly` sorting. */
export function searchGroupPosts(ctx: DomainContext, groupId: string, keyword: string, options?: SearchGroupPostsOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const cleanKeyword = requireNonEmpty(keyword, 'keyword');
  const filters = options?.recentOnly ? [JSON.stringify({ name: 'recent_posts', args: '' })] : [];
  let seq = 0;
  return paginateCursor(makeGroupPaginationArgs(options, (item) => readString(item, 'post_id') ?? readString(item, 'id') ?? `gp-${seq++}`, async (cursor) => {
    const res = await ctx.executor.execute<unknown>(
      'groups.searchPosts',
      {
        allow_streaming: false, count: options?.count ?? 5, cursor: cursor ?? null, feedLocation: 'SEARCH', feedbackSource: 23,
        fetch_filters: true, focusCommentID: null, locale: null, privacySelectorRenderLocation: 'STREAM',
        renderLocation: 'group_serp', scale: 1, stream_initial_count: 0, useDefaultActor: false,
        args: {
          callsite: 'scoped:group',
          config: { exact_match: false, high_confidence_config: null, intercept_config: null, sts_disambiguation: null, watch_config: null },
          context: { bsid: randomUUID(), tsid: Date.now().toString() },
          experience: { client_defined_experiences: ['ADS_PARALLEL_FETCH'], encoded_server_defined_params: null, item_id: cleanGroupId, type: 'GROUPS_SCOPED' },
          filters, text: cleanKeyword,
        },
      },
      toExecuteOptions(options),
    );
    return extractScopedPostsSlice(res.raw.mergedData);
  }));
}

function normalizeScheduleTimestamp(value: number | Date): number {
  const rawSeconds = value instanceof Date ? Math.floor(value.getTime() / 1000) : Math.floor(value);
  if (!Number.isFinite(rawSeconds) || rawSeconds <= 0) {
    throw new MetaGraphError({ category: 'validation', message: 'scheduledPublishTime must be a positive timestamp' });
  }
  return rawSeconds;
}

function renderScheduledMessage(input: GroupSchedulePostMessage): string {
  const rawText = typeof input === 'string' ? input : input.text;
  const shouldSpin = typeof input === 'string' || (input.spin !== false);
  const rendered = shouldSpin ? spinText(rawText, typeof input !== 'string' && typeof input.spin === 'object' ? input.spin : undefined) : rawText;
  return requireNonEmpty(rendered, 'message');
}

function buildInlineAttachments(mediaIds?: readonly string[], attachments?: readonly GroupMediaAttachmentInput[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const id of mediaIds ?? []) out.push({ photo: { id: requirePositiveId(id, 'mediaId') } });
  for (const item of attachments ?? []) {
    if (item.rawAttachment !== undefined) { out.push({ ...item.rawAttachment }); continue; }
    if (item.photoId !== undefined) out.push({ photo: { id: requirePositiveId(item.photoId, 'photoId') } });
    if (item.videoId !== undefined) out.push({ video: { id: requirePositiveId(item.videoId, 'videoId') } });
  }
  return out;
}

/** Schedules a group post using spintax rendering and uploaded media IDs or an optional media uploader port. */
export async function scheduleGroupPost(ctx: DomainContext, input: ScheduleGroupPostInput, options?: DomainCallOptions): Promise<ScheduleGroupPostResult> {
  const cleanGroupId = requirePositiveId(input.groupId, 'groupId');
  const actorId = resolveGroupsActorId(ctx, options);
  const scheduledPublishTime = normalizeScheduleTimestamp(input.scheduledPublishTime);
  const renderedMessage = renderScheduledMessage(input.message);
  const tagIds = (input.tagUserIds ?? []).map((id) => requirePositiveId(id, 'tagUserId'));
  const resolvedAttachments = buildInlineAttachments(input.mediaIds, input.attachments);
  if (input.mediaFiles !== undefined && input.mediaFiles.length > 0) {
    if (input.uploadMedia === undefined) {
      throw new MetaGraphError({ category: 'validation', message: 'uploadMedia port is required when mediaFiles are provided' });
    }
    const uploaded = await input.uploadMedia(ctx, input.mediaFiles, options);
    resolvedAttachments.push(...uploaded);
  }
  const res = await ctx.executor.execute<unknown>(
    'groups.schedulePost',
    {
      input: {
        composer_entry_point: 'inline_composer', composer_source_surface: 'group', composer_type: 'group',
        logging: { composer_session_id: randomUUID() }, source: 'WEB', message: { text: renderedMessage, ranges: [] },
        with_tags_ids: tagIds, inline_activities: [], text_format_preset_id: '0',
        unpublished_content_data: { scheduled_publish_time: scheduledPublishTime, unpublished_content_type: 'SCHEDULED' },
        tracking: [null], ...(resolvedAttachments.length > 0 ? { attachments: resolvedAttachments } : {}),
        event_share_metadata: { surface: 'newsfeed' }, audience: { to_id: cleanGroupId },
        actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      feedLocation: 'GROUP', feedbackSource: 0, focusCommentID: null, gridMediaWidth: null, groupID: null, scale: 1,
      privacySelectorRenderLocation: 'STREAM', renderLocation: 'group', useDefaultActor: false, isGroup: true,
    },
    toExecuteOptions(options),
  );
  const story = readPath(res.raw.mergedData, ['story_create.story']);
  const postId = isRecord(story) ? (readString(story, 'post_id') ?? readString(story, 'id')) : undefined;
  return {
    succeeded: isRecord(story),
    groupId: cleanGroupId,
    ...(postId !== undefined ? { postId } : {}),
    scheduledPublishTime,
    message: renderedMessage,
    raw: res.raw.mergedData,
  };
}
