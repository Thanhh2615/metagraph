import { randomUUID } from 'node:crypto';
import { MetaGraphError } from '../../core/protocol/errors.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import {
  extractConnection, readPath, requireNonEmpty, requirePositiveId, sleepAbortable, toExecuteOptions,
  type DomainCallOptions, type DomainContext,
} from '../_shared/context.js';
import { extractFeedbackId } from '../_shared/feedback.js';
import { createClientMutationId } from '../_shared/text.js';
import { listActivityPosts } from './feed.js';
import { resolvePostActorId } from './publish.js';
import type { BackdatePostInput, ComposerSuggestionItem, MarketplaceSeenResult, PostDetail } from './types.js';

const MAX_BATCH_POST_INFO = 50;

function encodeStoryToken(actorId: string, postId: string): string {
  return Buffer.from(`S:_I${actorId}:${postId}:${postId}`, 'utf8').toString('base64');
}

function findStoryNode(mergedData: Record<string, unknown>, data: unknown): Record<string, unknown> | undefined {
  if (isRecord(data) && (readString(data, 'post_id') !== undefined || isRecord(data['feedback']))) return data;
  const candidate = readPath(mergedData, ['node', 'story', 'node.story']);
  return isRecord(candidate) ? candidate : (isRecord(data) ? data : undefined);
}

function readFirstActorId(node: Record<string, unknown>): string | undefined {
  if (!Array.isArray(node['actors']) || !isRecord(node['actors'][0])) return undefined;
  return readString(node['actors'][0], 'id');
}

function enqueueObjectChildren(node: Record<string, unknown>, depth: number, queue: Array<{ readonly node: unknown; readonly depth: number }>): void {
  for (const val of Object.values(node)) {
    if (isRecord(val) || Array.isArray(val)) queue.push({ node: val, depth: depth + 1 });
  }
}

function readNestedActorId(story: Record<string, unknown>): string | undefined {
  const direct = readFirstActorId(story);
  if (direct !== undefined) return direct;
  const queue: Array<{ readonly node: unknown; readonly depth: number }> = [{ node: story, depth: 0 }];
  for (let i = 0; queue.length > 0 && i < 120; i += 1) {
    const entry = queue.shift();
    if (entry === undefined || entry.depth > 6 || !isRecord(entry.node)) continue;
    const found = readFirstActorId(entry.node);
    if (found !== undefined) return found;
    enqueueObjectChildren(entry.node, entry.depth, queue);
  }
  return undefined;
}

/** Fetches structured metadata and feedback identity for a single post ID. */
export async function getPostInfo(ctx: DomainContext, postId: string, options?: { readonly actorId?: string }, callOpts?: DomainCallOptions): Promise<PostDetail> {
  const cleanPostId = requirePositiveId(postId, 'postId');
  const actorId = options?.actorId?.trim() || resolvePostActorId(ctx, callOpts) || '0';
  const res = await ctx.executor.execute(
    'posts.getInfo',
    { storyID: encodeStoryToken(actorId, cleanPostId), feedbackSource: 2, scale: 1, useDefaultActor: false },
    toExecuteOptions(callOpts),
  );
  const story = findStoryNode(res.raw.mergedData, res.data);
  const feedbackId = extractFeedbackId(res.raw);
  const resolvedActor = story !== undefined ? readNestedActorId(story) : undefined;
  const msgObj = story !== undefined && isRecord(story['message']) ? story['message'] : undefined;
  const message = msgObj !== undefined ? readString(msgObj, 'text') : story !== undefined ? readString(story, 'message') : undefined;
  const tracking = story !== undefined ? readString(story, 'tracking') : undefined;
  const encryptedTracking = story !== undefined ? readString(story, 'encrypted_tracking') : undefined;
  const permalink = story !== undefined ? (readString(story, 'permalink_url') ?? readString(story, 'url')) : undefined;
  return {
    postId: cleanPostId,
    ...(feedbackId !== undefined ? { feedbackId } : {}),
    ...(resolvedActor !== undefined ? { actorId: resolvedActor } : {}),
    ...(message !== undefined ? { message } : {}),
    ...(tracking !== undefined ? { tracking } : {}),
    ...(encryptedTracking !== undefined ? { encryptedTracking } : {}),
    ...(permalink !== undefined ? { permalink } : {}),
    raw: story ?? res.data ?? res.raw.mergedData,
  };
}

/** Fetches metadata for up to 50 post IDs sequentially with optional inter-request delay. */
export async function getPostsInfoBatch(ctx: DomainContext, postIds: readonly string[], options?: { readonly delayMs?: number }, callOpts?: DomainCallOptions): Promise<PostDetail[]> {
  if (postIds.length > MAX_BATCH_POST_INFO) {
    throw new MetaGraphError({ category: 'validation', message: `At most ${MAX_BATCH_POST_INFO} post IDs are accepted` });
  }
  const delayMs = options?.delayMs ?? 0;
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    throw new MetaGraphError({ category: 'validation', message: 'delayMs must be a non-negative finite number' });
  }
  const details: PostDetail[] = [];
  for (let idx = 0; idx < postIds.length; idx += 1) {
    const id = postIds[idx];
    if (id === undefined) continue;
    details.push(await getPostInfo(ctx, id, undefined, callOpts));
    if (delayMs > 0 && idx < postIds.length - 1) await sleepAbortable(delayMs, callOpts?.signal);
  }
  return details;
}

/** Backdates an existing post's creation timestamp. */
export async function editPostDate(ctx: DomainContext, input: BackdatePostInput, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
  const cleanPostId = requirePositiveId(input.postId, 'postId');
  const actorId = resolvePostActorId(ctx, callOpts) || '0';
  const hour = input.hour ?? 0;
  const minute = input.minute ?? 0;
  if (!Number.isInteger(input.year) || input.month < 1 || input.month > 12 || !Number.isInteger(input.month) || input.day < 1 || input.day > 31 || !Number.isInteger(input.day) || hour < 0 || hour > 23 || !Number.isInteger(hour) || minute < 0 || minute > 59 || !Number.isInteger(minute)) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid backdate date/time components' });
  }
  return ctx.executor.execute(
    'posts.editDate',
    {
      input: {
        backdate_info: { day: input.day, hour, minute, month: input.month, year: input.year },
        story_id: encodeStoryToken(actorId, cleanPostId), actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(callOpts),
  );
}

async function runActivityBulkAction(
  ctx: DomainContext, postIds: readonly string[], action: 'MOVE_TO_TRASH' | 'EDIT_PRIVACY', extraInput: Readonly<Record<string, unknown>>, callOpts?: DomainCallOptions,
): Promise<boolean> {
  if (postIds.length === 0) return false;
  const res = await ctx.executor.execute(
    'posts.bulkAction',
    {
      input: {
        action, render_location: 'ACTIVITY_LOG', story_ids: postIds.map((id) => requireNonEmpty(id, 'postId')),
        transaction_id: String(Date.now()), actor_id: resolvePostActorId(ctx, callOpts), ...extraInput,
      },
      client_mutation_id: createClientMutationId(),
    },
    toExecuteOptions(callOpts),
  );
  const completed = toFiniteNumber(readPath(res.raw.mergedData, 'activity_log_bulk_action.status_detail.completed'));
  return completed !== undefined && completed > 0;
}

/** Moves the specified story IDs to trash via activity log bulk action. */
export async function deletePosts(ctx: DomainContext, postIds: readonly string[], callOpts?: DomainCallOptions): Promise<boolean> {
  return runActivityBulkAction(ctx, postIds, 'MOVE_TO_TRASH', { category_key: 'MANAGEPOSTSPHOTOSANDVIDEOS' }, callOpts);
}

/** Updates privacy settings on the specified story IDs via activity log bulk action. */
export async function setPostsPrivacy(
  ctx: DomainContext, postIds: readonly string[],
  privacyInput: Readonly<Record<string, unknown>> = { allow: [], base_state: 'SELF', deny: [], tag_expansion_state: 'UNSPECIFIED' },
  callOpts?: DomainCallOptions,
): Promise<boolean> {
  return runActivityBulkAction(ctx, postIds, 'EDIT_PRIVACY', { category_key: 'MANAGEYOURPOSTS', privacy_row_input: privacyInput }, callOpts);
}

/** Scans activity log items and bulk-deletes all collected story IDs. */
export async function deleteAllActivityPosts(ctx: DomainContext, options?: { readonly maxPages?: number; readonly maxItems?: number }, callOpts?: DomainCallOptions): Promise<boolean> {
  const feed = await listActivityPosts(ctx, options, callOpts);
  return feed.items.length > 0 ? deletePosts(ctx, feed.items.map((item) => item.id), callOpts) : false;
}

/** Fetches detailed metadata for a marketplace listing. */
export async function getMarketplaceListingInfo(ctx: DomainContext, listingId: string, callOpts?: DomainCallOptions): Promise<unknown> {
  const res = await ctx.executor.execute(
    'misc.marketplaceListingDetail',
    { feedbackSource: 56, feedLocation: 'MARKETPLACE_MEGAMALL', scale: 1, targetId: requireNonEmpty(listingId, 'listingId'), useDefaultActor: false },
    toExecuteOptions(callOpts),
  );
  return res.data ?? res.raw.mergedData;
}

/** Marks one or more marketplace listings as seen. */
export async function markMarketplaceListingsSeen(ctx: DomainContext, listingIds: readonly string[], callOpts?: DomainCallOptions): Promise<MarketplaceSeenResult[]> {
  const cleanIds = listingIds.map((id) => requireNonEmpty(id, 'listingId'));
  const actorId = resolvePostActorId(ctx, callOpts);
  const results: MarketplaceSeenResult[] = [];
  for (const cleanId of cleanIds) {
    const res = await ctx.executor.execute(
      'misc.marketplaceMarkSeen',
      { input: { has_seen: true, product_item_id: cleanId, actor_id: actorId, client_mutation_id: createClientMutationId() } },
      toExecuteOptions(callOpts),
    );
    results.push({ productItemId: cleanId, seen: readPath(res.raw.mergedData, 'marketplace_listing_seen.seen') !== false, raw: res.data ?? res.raw.mergedData });
  }
  return results;
}

/** Updates the active marketplace buy location coordinates. */
export async function setMarketplaceLocation(ctx: DomainContext, latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    throw new MetaGraphError({ category: 'validation', message: 'latitude and longitude must be finite numbers' });
  }
  return ctx.executor.execute(
    'misc.marketplaceSetLocation',
    { input: { latitude, longitude, actor_id: resolvePostActorId(ctx, callOpts), client_mutation_id: createClientMutationId() } },
    toExecuteOptions(callOpts),
  );
}

function mapSuggestionNode(rawNode: unknown): ComposerSuggestionItem | undefined {
  if (!isRecord(rawNode)) return undefined;
  const id = readString(rawNode, 'id')?.trim();
  const name = readString(rawNode, 'name')?.trim() ?? readString(rawNode, 'title')?.trim();
  if (id === undefined || id.length === 0 || name === undefined || name.length === 0) return undefined;
  const subtitle = readString(rawNode, 'subtitle') ?? readString(rawNode, 'subtext');
  return { id, name, ...(subtitle !== undefined ? { subtitle } : {}), raw: rawNode };
}

/** Queries location place suggestions for composer check-in attachments. */
export async function searchLocationSuggestions(ctx: DomainContext, query: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
  const res = await ctx.executor.execute(
    'posts.searchLocationTypeahead',
    { query_data: { caller_platform: 'COMPOSER_CHECKIN', query: requireNonEmpty(query, 'query') }, num_nearby_places: 20, category_icon_size: 72 },
    toExecuteOptions(callOpts),
  );
  return extractConnection(res.raw.mergedData, ['viewer.place_typeahead', 'place_typeahead'], mapSuggestionNode).items;
}

/** Queries friend tag suggestions for composer tagging. */
export async function searchTagSuggestions(ctx: DomainContext, keyword: string, profileId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
  const res = await ctx.executor.execute(
    'posts.searchTagSuggestions',
    { query: requireNonEmpty(keyword, 'keyword'), profile_id: requirePositiveId(profileId, 'profileId'), session_id: randomUUID() },
    toExecuteOptions(callOpts),
  );
  return extractConnection(res.raw.mergedData, ['viewer.tag_suggestions', 'tag_suggestion_search'], mapSuggestionNode).items;
}

/** Retrieves available composer text background preset metadata. */
export async function getComposerPresets(ctx: DomainContext, callOpts?: DomainCallOptions): Promise<unknown> {
  const res = await ctx.executor.execute('posts.getComposerPresets', { containsCustomSwatchCategory: false, scale: 1 }, toExecuteOptions(callOpts));
  return res.data ?? res.raw.mergedData;
}

/** Fetches link attachment preview metadata for a URL prior to posting. */
export async function getLinkPreview(ctx: DomainContext, url: string, callOpts?: DomainCallOptions): Promise<unknown> {
  const res = await ctx.executor.execute('posts.linkPreview', { url: requireNonEmpty(url, 'url') }, toExecuteOptions(callOpts));
  return res.data ?? res.raw.mergedData;
}

/** Fetches group highlight/mention targets for a group post. */
export async function getGroupHighlightMentions(ctx: DomainContext, postId: string, groupId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
  const res = await ctx.executor.execute(
    'posts.groupMentionsLookup',
    { scale: 1, groupID: requirePositiveId(groupId, 'groupId'), postID: requirePositiveId(postId, 'postId'), firstDegreeFilters: ['USER', 'EVENT', 'GROUP', 'PAGE'], canUseSections: false },
    toExecuteOptions(callOpts),
  );
  const list = readPath(res.raw.mergedData, ['group_typeahead_search', 'mentions']);
  return Array.isArray(list) ? list.map(mapSuggestionNode).filter((item): item is ComposerSuggestionItem => item !== undefined) : [];
}

/** Updates the active account UI locale preference. */
export async function setLocale(ctx: DomainContext, locale: string, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
  return ctx.executor.execute(
    'misc.setLocale',
    { input: { locale: requireNonEmpty(locale, 'locale'), actor_id: resolvePostActorId(ctx, callOpts), client_mutation_id: createClientMutationId() } },
    toExecuteOptions(callOpts),
  );
}
