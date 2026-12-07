import { MetaGraphError } from '../../core/protocol/errors.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import {
  type ConnectionSlice,
  type DomainCallOptions,
  type DomainContext,
  extractConnection,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
} from '../_shared/context.js';
import { encodeApprovalTargetId } from '../_shared/feedback.js';
import { paginateCursor } from '../_shared/pagination.js';
import {
  createClientMutationId,
  formatCommentMessage,
  type MentionNameResolver,
  type MentionRange,
  spinText,
  type SpinTextOptions,
  toRichTextBlocks,
} from '../_shared/text.js';
import { resolveInteractionTarget } from './reactions.js';
import type {
  ListResharesInput,
  ListResharesResult,
  ReshareItem,
  ShareGroupInput,
  ShareResult,
  ShareStoryInput,
  ShareTargetResolver,
  ShareWallInput,
} from './types.js';

const RESHARE_CONNECTION_PATHS = ['reshares', 'node.reshares'] as const;

function resolveActorId(ctx: DomainContext, options?: DomainCallOptions): string | undefined {
  const candidate = options?.actorId ?? options?.expectedActorId ?? ctx.session?.getActiveActorId();
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

async function formatShareMessage(
  rawMessage: string | undefined,
  spin: boolean | SpinTextOptions | undefined,
  resolveMentionName: MentionNameResolver | undefined,
): Promise<{ readonly text: string; readonly ranges: readonly MentionRange[] }> {
  const base = rawMessage ?? '';
  const spun = spin !== undefined && spin !== false ? spinText(base, typeof spin === 'object' ? spin : undefined) : base;
  const formatted = await formatCommentMessage(spun, resolveMentionName);
  return { text: formatted.text, ranges: formatted.ranges };
}

function coerceShareParam(value: string): number | string {
  if (!/^\d+$/.test(value)) return value;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : value;
}

async function buildShareScrapePayload(
  postId: string,
  explicitData: string | undefined,
  explicitType: string | undefined,
  explicitTracking: string | undefined,
  resolveShareTarget: ShareTargetResolver | undefined,
  signal: AbortSignal | undefined,
): Promise<{ readonly scrapeData: string; readonly encryptedTracking: string }> {
  const resolved = explicitData === undefined && resolveShareTarget !== undefined
    ? await resolveShareTarget(postId, ...(signal !== undefined ? [{ signal }] : []))
    : undefined;
  const shareType = explicitType ?? resolved?.shareType ?? '22';
  const encryptedTracking = explicitTracking ?? resolved?.encryptedTracking ?? '';
  const scrapeData = explicitData ?? JSON.stringify({
    share_type: coerceShareParam(shareType),
    share_params: [coerceShareParam(postId)],
  });
  return { scrapeData, encryptedTracking };
}

function buildShareResult(result: ExecutionResult<unknown>, clientMutationId: string): ShareResult {
  const storyId = readString(isRecord(result.data) ? result.data : {}, 'id')
    ?? (typeof readPath(result.raw.mergedData, ['story_create.story_id', 'story_create.story.id']) === 'string'
      ? String(readPath(result.raw.mergedData, ['story_create.story_id', 'story_create.story.id']))
      : undefined);
  const postId = typeof readPath(result.raw.mergedData, ['story_create.post_id']) === 'string'
    ? String(readPath(result.raw.mergedData, ['story_create.post_id']))
    : undefined;
  return {
    ...(storyId !== undefined ? { storyId } : {}),
    ...(postId !== undefined ? { postId } : {}),
    clientMutationId,
    raw: result,
  };
}

/** Shares a post or photo onto the active actor's wall/timeline. */
export async function shareToWall(ctx: DomainContext, input: ShareWallInput, options?: DomainCallOptions): Promise<ShareResult> {
  const postId = requireNonEmpty(input.postId, 'postId');
  const message = await formatShareMessage(input.message, input.spin, input.resolveMentionName);
  const { scrapeData, encryptedTracking } = await buildShareScrapePayload(
    postId,
    input.shareScrapeData,
    input.shareType,
    input.encryptedTracking,
    input.resolveShareTarget,
    options?.signal,
  );
  const clientMutationId = createClientMutationId();
  const sessionId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const variables = {
    feedLocation: 'NEWSFEED',
    feedbackSource: 1,
    focusCommentID: null,
    gridMediaWidth: null,
    groupID: null,
    scale: 1,
    privacySelectorRenderLocation: 'STREAM',
    renderLocation: 'homepage_stream',
    useDefaultActor: false,
    isFeed: true,
    input: {
      composer_entry_point: 'share_modal',
      composer_source_surface: 'feed_story',
      composer_type: 'share',
      idempotence_token: `${sessionId}_FEED`,
      source: 'WWW',
      attachments: [{ link: { link_call_to_action_type: null, link_preview_photo_id: null, share_scrape_data: scrapeData } }],
      reshare_original_post: 'RESHARE_ORIGINAL_POST',
      audience: { privacy: { allow: [], base_state: input.privacy ?? 'EVERYONE', deny: [], tag_expansion_state: 'UNSPECIFIED' } },
      is_tracking_encrypted: true,
      tracking: encryptedTracking.length > 0 ? [encryptedTracking, null] : [null],
      message,
      logging: { composer_session_id: sessionId },
      event_share_metadata: { surface: 'newsfeed' },
      ...(actorId !== undefined ? { actor_id: actorId } : {}),
      client_mutation_id: clientMutationId,
    },
  };
  const raw = await ctx.executor.execute('interactions.shareWall', variables, toExecuteOptions(options));
  return buildShareResult(raw, clientMutationId);
}

/** Shares a post or photo into a target group with Draft rich-text blocks. */
export async function shareToGroup(ctx: DomainContext, input: ShareGroupInput, options?: DomainCallOptions): Promise<ShareResult> {
  const groupId = requirePositiveId(input.groupId, 'groupId');
  const postId = requireNonEmpty(input.postId, 'postId');
  const message = await formatShareMessage(input.message, input.spin, input.resolveMentionName);
  const { scrapeData } = await buildShareScrapePayload(
    postId,
    input.shareScrapeData,
    input.shareType,
    undefined,
    input.resolveShareTarget,
    options?.signal,
  );
  const composedText: unknown = JSON.parse(toRichTextBlocks(message.text));
  const clientMutationId = createClientMutationId();
  const sessionId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const variables = {
    feedLocation: 'GROUP',
    feedbackSource: 0,
    focusCommentID: null,
    gridMediaWidth: null,
    groupID: null,
    scale: 1,
    privacySelectorRenderLocation: 'STREAM',
    renderLocation: 'group',
    useDefaultActor: false,
    isGroup: true,
    input: {
      composer_entry_point: 'inline_composer',
      composer_source_surface: 'group',
      composer_type: 'group',
      logging: { composer_session_id: sessionId },
      source: 'WWW',
      is_tracking_encrypted: true,
      tracking: [null],
      message,
      with_tags_ids: null,
      inline_activities: [],
      text_format_preset_id: '0',
      group_flair: { flair_id: null },
      attachments: [{ link: { link_call_to_action_type: null, link_preview_photo_id: null, share_scrape_data: scrapeData } }],
      reshare_original_post: 'RESHARE_ORIGINAL_POST',
      composed_text: composedText,
      event_share_metadata: { surface: 'newsfeed' },
      audience: { to_id: groupId },
      ...(actorId !== undefined ? { actor_id: actorId } : {}),
      client_mutation_id: clientMutationId,
    },
  };
  const raw = await ctx.executor.execute('interactions.shareGroup', variables, toExecuteOptions(options));
  return buildShareResult(raw, clientMutationId);
}

/** Reshares a post or photo directly to the actor's own story. */
export async function shareToStory(ctx: DomainContext, input: ShareStoryInput, options?: DomainCallOptions): Promise<ShareResult> {
  const ownerId = requirePositiveId(input.ownerId, 'ownerId');
  const postId = requirePositiveId(input.postId, 'postId');
  const linkableId = input.isPhoto === true
    ? encodeApprovalTargetId(ownerId, postId)
    : Buffer.from(`S:_I${ownerId}:${postId}:${postId}`, 'utf8').toString('base64');
  const clientMutationId = createClientMutationId();
  const actorId = resolveActorId(ctx, options);
  const variables = {
    scale: 1,
    bucketsToFetch: 8,
    blur: 10,
    trayType: null,
    input: {
      attachments: [{ link: { internal_linkable_id: linkableId } }],
      ...(actorId !== undefined ? { audiences: [{ stories: { self: { target_id: actorId } } }], actor_id: actorId } : {}),
      source: 'WWW',
      tracking: [null],
      client_mutation_id: clientMutationId,
    },
  };
  const raw = await ctx.executor.execute('interactions.shareStory', variables, toExecuteOptions(options));
  return buildShareResult(raw, clientMutationId);
}

function mapReshareNode(rawNode: unknown): ReshareItem | undefined {
  if (!isRecord(rawNode)) return undefined;
  const id = readString(rawNode, 'id')?.trim() ?? readString(rawNode, 'post_id')?.trim();
  if (id === undefined || id.length === 0) return undefined;
  const postId = readString(rawNode, 'post_id');
  const url = readString(rawNode, 'url');
  const rawActor = readPath(rawNode, ['actors.0']);
  const authorId = isRecord(rawActor) ? readString(rawActor, 'id') : undefined;
  const authorName = isRecord(rawActor) ? readString(rawActor, 'name') : undefined;
  const rawMsg = readPath(rawNode, ['message.text']);
  const messageText = typeof rawMsg === 'string' ? rawMsg : undefined;
  const createdTime = toFiniteNumber(rawNode['creation_time']);
  return {
    id,
    ...(postId !== undefined ? { postId } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(authorId !== undefined ? { authorId } : {}),
    ...(authorName !== undefined ? { authorName } : {}),
    ...(messageText !== undefined ? { messageText } : {}),
    ...(createdTime !== undefined ? { createdTime } : {}),
    raw: rawNode,
  };
}

function extractResharesSlice(result: ExecutionResult<unknown>): ConnectionSlice<ReshareItem> {
  if (isRecord(result.data) && (Array.isArray(result.data['edges']) || Array.isArray(result.data['nodes']))) {
    return extractConnection({ root: result.data }, ['root'], mapReshareNode);
  }
  const fromData = extractConnection(result.data, RESHARE_CONNECTION_PATHS, mapReshareNode);
  if (fromData.items.length > 0 || fromData.hasNextPage || fromData.endCursor !== undefined) return fromData;
  return extractConnection(result.raw.mergedData, RESHARE_CONNECTION_PATHS, mapReshareNode);
}

/** Lists reshares of a post using bounded cursor pagination and deduplication. */
export async function listReshares(ctx: DomainContext, input: ListResharesInput, options?: DomainCallOptions): Promise<ListResharesResult> {
  const { feedbackId } = await resolveInteractionTarget({
    targetId: input.postId,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const executeOptions = toExecuteOptions(options);
  const pageResult = await paginateCursor<ReshareItem>({
    getId: (item) => item.id,
    ...(input.cursor !== undefined ? { initialCursor: input.cursor } : {}),
    ...(input.maxPages !== undefined ? { maxPages: input.maxPages } : {}),
    ...(input.maxItems !== undefined ? { maxItems: input.maxItems } : {}),
    ...(input.delayMs !== undefined ? { delayMs: input.delayMs } : {}),
    resetOnInvalidFirstCursor: input.resetOnInvalidFirstCursor ?? true,
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
    fetchPage: async (cursor) => {
      const res = await ctx.executor.execute(
        'interactions.listReshares',
        { count: input.count ?? 10, cursor: cursor ?? null, id: feedbackId },
        executeOptions,
      );
      return extractResharesSlice(res);
    },
  });
  return { ...pageResult, feedbackId };
}

/** Fetches serialized link-preview `share_scrape_data` for an HTTP/HTTPS URL. */
export async function scrapeShareLink(ctx: DomainContext, linkUrl: string, options?: DomainCallOptions): Promise<string | undefined> {
  const trimmed = requireNonEmpty(linkUrl, 'linkUrl');
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid share link URL' });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MetaGraphError({ category: 'validation', message: 'Share link URL must use http or https' });
  }
  const res = await ctx.executor.execute('interactions.scrapeShareLink', { params: { url: parsed.href } }, toExecuteOptions(options));
  if (typeof res.data === 'string' && res.data.length > 0) return res.data;
  const fallback = readPath(res.raw.mergedData, ['link_preview.share_scrape_data']);
  return typeof fallback === 'string' && fallback.length > 0 ? fallback : undefined;
}
