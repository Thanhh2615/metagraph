import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type DomainCallOptions,
  type DomainContext,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  resolveOptionalActorId,
  toExecuteOptions,
} from '../_shared/context.js';
import { encodeFeedbackId, normalizeCommentIdentity } from '../_shared/feedback.js';
import { createClientMutationId, formatCommentMessage, type MentionRange, spinText } from '../_shared/text.js';
import { isCurrentCommentTargetUrl, resolveCommentTarget } from './list.js';
import type {
  CommentAttachmentInput,
  CommentAttachmentUploader,
  CommentLivestreamInput,
  CommentWriteResult,
  CreateAnonymousCommentInput,
  CreateCommentInput,
  PinLivestreamCommentInput,
  PublishVideoCommentInput,
  ReplyCommentInput,
} from './types.js';

interface MediaAttachmentSpec {
  readonly photoId?: string;
  readonly videoId?: string;
  readonly photoIds?: readonly string[];
  readonly videoIds?: readonly string[];
  readonly attachments?: readonly CommentAttachmentInput[];
  readonly attachmentSources?: readonly (string | null | undefined)[];
  readonly uploadAttachment?: CommentAttachmentUploader;
}

function hasNonEmptyAttachmentSource(sources: readonly (string | null | undefined)[] | undefined): boolean {
  if (sources === undefined) return true;
  return sources.some((entry) => typeof entry === 'string' && entry.trim().length > 0);
}

async function resolveAttachments(spec: MediaAttachmentSpec): Promise<CommentAttachmentInput[] | null> {
  const collected: CommentAttachmentInput[] = [...(spec.attachments ?? [])];
  if (spec.uploadAttachment !== undefined && hasNonEmptyAttachmentSource(spec.attachmentSources)) {
    collected.push(...(await spec.uploadAttachment()));
  }
  for (const id of [spec.photoId, spec.videoId, ...(spec.photoIds ?? []), ...(spec.videoIds ?? [])]) {
    if (id !== undefined) collected.push({ media: { id: requireNonEmpty(id, 'mediaId') } });
  }
  return collected.length > 0 ? collected : null;
}

async function preparePayload(
  msgSpec: Pick<CreateCommentInput, 'message' | 'spin' | 'resolveMentionName'>,
  mediaSpec: MediaAttachmentSpec,
): Promise<{ readonly message: { readonly text: string; readonly ranges: readonly MentionRange[] }; readonly attachments: CommentAttachmentInput[] | null }> {
  const raw = msgSpec.message ?? '';
  const spun = msgSpec.spin !== undefined && msgSpec.spin !== false
    ? spinText(raw, typeof msgSpec.spin === 'object' ? msgSpec.spin : undefined)
    : raw;
  const formatted = await formatCommentMessage(spun, msgSpec.resolveMentionName);
  const attachments = await resolveAttachments(mediaSpec);
  if (formatted.text.trim().length === 0 && attachments === null) {
    throw new MetaGraphError({ category: 'validation', message: 'Comment message or attachment is required' });
  }
  return { message: { text: formatted.text, ranges: formatted.ranges }, attachments };
}

function buildBaseCommentInput(params: {
  readonly clientMutationId: string;
  readonly feedbackId: string;
  readonly message: { readonly text: string; readonly ranges: readonly MentionRange[] };
  readonly attachments: CommentAttachmentInput[] | null;
  readonly feedbackSource: string;
  readonly actorId?: string;
  readonly tracking?: readonly (string | null)[];
  readonly originUri?: string;
}): Record<string, unknown> {
  return {
    client_mutation_id: params.clientMutationId,
    ...(params.actorId !== undefined ? { actor_id: params.actorId } : {}),
    attachments: params.attachments,
    feedback_id: params.feedbackId,
    formatting_style: null,
    is_inline_vote_enabled_for_qna: false,
    message: params.message,
    vod_video_timestamp: null,
    is_tracking_encrypted: true,
    tracking: params.tracking ?? [null],
    feedback_source: params.feedbackSource,
    idempotence_token: `client:${createClientMutationId()}`,
    session_id: createClientMutationId(),
    downstream_share_session_id: createClientMutationId(),
    ...(params.originUri !== undefined ? { downstream_share_session_origin_uri: params.originUri, downstream_share_session_start_time: String(Date.now()) } : {}),
  };
}

function buildWriteResult(
  result: ExecutionResult<unknown>,
  feedbackId: string,
  clientMutationId: string,
  pinnedCommentId?: string,
): CommentWriteResult {
  const direct = isRecord(result.data) && (readString(result.data, 'id') !== undefined || readString(result.data, 'legacy_token') !== undefined)
    ? result.data
    : undefined;
  const candidate = direct ?? readPath(result.raw.mergedData, [
    'comment_create.feedback_comment_edge.node',
    'comment_create.comment',
    'pinned_comment_event_create.pinned_comment_event.pinned_comment',
  ]);
  const node = isRecord(candidate) ? candidate : undefined;
  const commentId = node !== undefined ? readString(node, 'id') : undefined;
  const legacyId = node !== undefined ? (readString(node, 'legacy_token') ?? readString(node, 'legacy_id')) : undefined;
  return {
    ...(commentId !== undefined ? { commentId } : {}),
    ...(legacyId !== undefined ? { legacyId } : {}),
    feedbackId,
    clientMutationId,
    ...(pinnedCommentId !== undefined ? { pinnedCommentId } : {}),
    raw: result,
  };
}

function resolveFeedLocation(isReel: boolean, isPhoto: boolean, groupId: string | undefined, originUrl: string): string {
  if (isReel && groupId === undefined) return 'MEDIA_VIEWER';
  if (groupId !== undefined) return /\/(?:posts|permalink)\//.test(originUrl) ? 'POST_PERMALINK_DIALOG' : 'GROUP';
  return isPhoto ? 'MEDIA_VIEWER' : 'POST_PERMALINK_DIALOG';
}

/** Creates a top-level comment on a post, photo, group story, or reel. */
export async function createComment(ctx: DomainContext, input: CreateCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
  const target = await resolveCommentTarget({
    postId: input.postId,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.groupId !== undefined ? { groupId: requirePositiveId(input.groupId, 'groupId') } : {}),
    ...(input.isReel !== undefined ? { isReel: input.isReel } : {}),
    ...(input.tracking !== undefined ? { tracking: input.tracking } : {}),
    ...(input.encryptedTracking !== undefined ? { encryptedTracking: input.encryptedTracking } : {}),
    ...(input.originUrl !== undefined ? { url: input.originUrl } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const { message, attachments } = await preparePayload(input, input);
  const clientMutationId = createClientMutationId();
  const actorId = resolveOptionalActorId(ctx, options);
  const isReelRequest = target.isReel && target.groupId === undefined;
  const originUri = target.url.split('#')[0] ?? '';
  const tracking = target.tracking !== null ? [target.tracking] : target.encryptedTracking.length > 0 ? [target.encryptedTracking] : [null];
  const variables = {
    feedLocation: input.feedLocation ?? resolveFeedLocation(target.isReel, input.isPhoto === true, target.groupId, originUri),
    feedbackSource: isReelRequest ? 65 : 2,
    groupID: isReelRequest ? null : (target.groupId ?? null),
    input: buildBaseCommentInput({
      clientMutationId,
      feedbackId: target.feedbackId,
      message,
      attachments,
      feedbackSource: isReelRequest ? 'MEDIA_VIEWER' : 'OBJECT',
      ...(!isReelRequest && actorId !== undefined ? { actorId } : {}),
      tracking,
      originUri,
    }),
  };
  return buildWriteResult(await ctx.executor.execute('comments.create', variables, toExecuteOptions(options)), target.feedbackId, clientMutationId);
}

async function resolveReplyFeedbackId(
  input: ReplyCommentInput,
  parentId: string,
  commentId: string,
  groupId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string> {
  if (input.feedbackId !== undefined) return encodeFeedbackId(requireNonEmpty(input.feedbackId, 'feedbackId'));
  if (parentId.length > 0) return encodeFeedbackId(`${parentId}_${commentId}`);
  if (input.resolveTarget === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'Parent post ID or feedbackId is required to reply to a comment' });
  }
  const resolved = await input.resolveTarget(commentId, {
    ...(groupId !== undefined ? { groupId } : {}),
    ...(input.isReel !== undefined ? { isReel: input.isReel } : {}),
    ...(signal !== undefined ? { signal } : {}),
  });
  const rawId = typeof resolved === 'string' ? resolved : resolved?.feedbackId;
  const encoded = rawId !== undefined ? encodeFeedbackId(rawId) : '';
  if (encoded.length === 0) throw new MetaGraphError({ category: 'validation', message: 'Failed to resolve reply target feedbackId' });
  return encoded;
}

/** Replies to an existing comment using normalized post/comment/permalink identities. */
export async function replyComment(ctx: DomainContext, input: ReplyCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
  const identity = normalizeCommentIdentity(
    input.postId,
    input.commentId,
    input.allowedPermalinkHosts !== undefined ? { allowedHosts: input.allowedPermalinkHosts } : undefined,
  );
  if (input.navigateToTarget === true && ctx.page !== undefined && typeof ctx.page.goto === 'function') {
    const profile = ctx.profile ?? DEFAULT_WIRE_PROFILE;
    const currentUrl = typeof ctx.page.url === 'function' ? String(await ctx.page.url()) : '';
    const alreadyOnTarget = isCurrentCommentTargetUrl(currentUrl, identity, {
      profile,
      ...(input.allowedPermalinkHosts !== undefined ? { allowedHosts: input.allowedPermalinkHosts } : {}),
    });
    if (!alreadyOnTarget) {
      const targetUrl =
        identity.permalink ??
        (identity.parentId.length > 0
          ? `${profile.origins.web}/${identity.parentId}/?comment_id=${identity.commentId}`
          : `${profile.origins.web}/${identity.commentId}`);
      await ctx.page.goto(
        targetUrl,
        options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined,
      );
    }
  }
  const groupId = input.groupId !== undefined ? requirePositiveId(input.groupId, 'groupId') : undefined;
  const feedbackId = await resolveReplyFeedbackId(input, identity.parentId, identity.commentId, groupId, options?.signal);
  const { message, attachments } = await preparePayload(input, input);
  const clientMutationId = createClientMutationId();
  const actorId = resolveOptionalActorId(ctx, options);
  const parentTokenRaw = identity.parentId.length > 0 ? `comment:${identity.parentId}_${identity.commentId}` : `comment:${identity.commentId}`;
  const variables = {
    feedLocation: input.feedLocation ?? (input.isReel ? 'MEDIA_VIEWER' : groupId !== undefined ? 'GROUP' : 'PERMALINK'),
    feedbackSource: input.isReel ? 65 : 2,
    groupID: groupId ?? null,
    focusCommentID: identity.commentId,
    input: {
      ...buildBaseCommentInput({
        clientMutationId,
        feedbackId,
        message,
        attachments,
        feedbackSource: input.isReel ? 'MEDIA_VIEWER' : 'OBJECT',
        ...(actorId !== undefined ? { actorId } : {}),
        originUri: (input.originUrl ?? identity.permalink ?? '').split('#')[0] ?? '',
      }),
      reply_comment_parent_id: Buffer.from(parentTokenRaw, 'utf8').toString('base64'),
      reply_target_clicked: true,
      feedback_referrer: '/',
    },
  };
  return buildWriteResult(await ctx.executor.execute('comments.reply', variables, toExecuteOptions(options)), feedbackId, clientMutationId);
}

/** Posts an anonymous comment in a group under the supplied anonymous actor identity. */
export async function commentAnonymous(ctx: DomainContext, input: CreateAnonymousCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
  const groupId = requirePositiveId(input.groupId, 'groupId');
  const actorId = requirePositiveId(input.anonymousActorId, 'anonymousActorId');
  const target = await resolveCommentTarget({
    postId: input.postId,
    groupId,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const { message, attachments } = await preparePayload(input, input);
  const clientMutationId = createClientMutationId();
  const variables = {
    feedLocation: 'GROUP',
    feedbackSource: 0,
    groupID: groupId,
    input: buildBaseCommentInput({ clientMutationId, feedbackId: target.feedbackId, message, attachments, feedbackSource: 'PROFILE', actorId }),
  };
  return buildWriteResult(await ctx.executor.execute('comments.createAnonymous', variables, toExecuteOptions(options)), target.feedbackId, clientMutationId);
}

/** Pins a comment on a livestream video. */
export async function pinLivestreamComment(ctx: DomainContext, input: PinLivestreamCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
  const commentId = requireNonEmpty(input.commentId, 'commentId');
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const clientMutationId = createClientMutationId();
  const actorId = resolveOptionalActorId(ctx, options);
  const variables = {
    feedLocation: 'TAHOE',
    scale: 1,
    useDefaultActor: false,
    input: { comment_id: commentId, video_id: videoId, video_time_offset: input.videoTimeOffset ?? 0, ...(actorId !== undefined ? { actor_id: actorId } : {}), client_mutation_id: clientMutationId },
  };
  return buildWriteResult(await ctx.executor.execute('comments.pinLivestream', variables, toExecuteOptions(options)), encodeFeedbackId(videoId), clientMutationId);
}

/** Sends a livestream comment (`quick` or `post` mode) and optionally pins the created comment. */
export async function commentLivestream(ctx: DomainContext, input: CommentLivestreamInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
  const livestreamId = input.pin === true
    ? requirePositiveId(input.livestreamId, 'livestreamId')
    : requireNonEmpty(input.livestreamId, 'livestreamId');
  requireNonEmpty(input.message, 'message');
  const target = await resolveCommentTarget({
    postId: livestreamId,
    ...(input.feedbackId !== undefined ? { explicitFeedbackId: input.feedbackId } : {}),
    ...(input.resolveTarget !== undefined ? { resolveTarget: input.resolveTarget } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  });
  const { message } = await preparePayload(input, {});
  const clientMutationId = createClientMutationId();
  const actorId = resolveOptionalActorId(ctx, options);
  const isPostMode = input.mode === 'post';
  const baseInput = buildBaseCommentInput({
    clientMutationId,
    feedbackId: target.feedbackId,
    message,
    attachments: null,
    feedbackSource: 'TAHOE',
    ...(!isPostMode && actorId !== undefined ? { actorId } : {}),
    ...(isPostMode ? { originUri: '' } : {}),
  });
  const variables = isPostMode
    ? { feedLocation: 'TAHOE', feedbackSource: 41, groupID: null, input: { ...baseInput, vod_video_timestamp: input.vodTimestamp ?? 0 } }
    : { feedLocation: 'TAHOE', scale: 1, useDefaultActor: false, input: { ...baseInput, feedback_referrer: '/', live_video_quick_comment_quality: 'DEFAULT', live_video_timestamp: input.timestampSeconds ?? 35 } };
  const initial = buildWriteResult(await ctx.executor.execute(isPostMode ? 'comments.create' : 'comments.createLivestream', variables, toExecuteOptions(options)), target.feedbackId, clientMutationId);
  if (input.pin !== true || initial.commentId === undefined) return initial;
  const pinned = await pinLivestreamComment(ctx, { commentId: initial.commentId, videoId: livestreamId }, options);
  return { ...initial, ...(pinned.commentId !== undefined ? { pinnedCommentId: pinned.commentId } : {}) };
}

/** Publishes an already-uploaded comment video asset by `videoId` without importing media modules. */
export async function publishVideoComment(ctx: DomainContext, input: PublishVideoCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
  const videoId = requirePositiveId(input.videoId, 'videoId');
  const actorId = resolveOptionalActorId(ctx, options, input.actorId);
  if (actorId === undefined) throw new MetaGraphError({ category: 'validation', message: 'actorId is required to publish a video comment' });
  const clientMutationId = createClientMutationId();
  const variables = {
    input: {
      basic_data: {
        source: input.source ?? 'COMPOSER', target_id: actorId, video_id: videoId, waterfall_id: createClientMutationId().replace(/-/g, ''),
        creator_product: '2', composer_entry_point_ref: input.entryPoint ?? 'feed_story', composer_dialog_version: null, has_file_been_replaced: false, supports_chunking: true,
      },
      thumbnail_data: {}, ad_break_data: {}, post_status_data: { expire_type: null }, actor_id: actorId, client_mutation_id: clientMutationId,
    },
  };
  return buildWriteResult(await ctx.executor.execute('comments.publishVideoComment', variables, toExecuteOptions(options)), encodeFeedbackId(videoId), clientMutationId);
}
