import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import type { PaginateCursorResult } from '../_shared/pagination.js';
import type { MentionNameResolver, SpinTextOptions } from '../_shared/text.js';

/** Normalized comment author projection extracted from upstream comment nodes. */
export interface CommentAuthor {
  readonly id: string;
  readonly name?: string;
  readonly url?: string;
  readonly avatarUrl?: string;
  readonly isVerified?: boolean;
}

/** Normalized comment entry returned by `listComments`. */
export interface CommentItem {
  readonly id: string;
  readonly legacyId?: string;
  readonly text: string;
  readonly author?: CommentAuthor;
  readonly createdTime?: number;
  readonly depth?: number;
  readonly feedbackId?: string;
  readonly raw: Record<string, unknown>;
}

/** Resolved feedback target metadata returned by an optional `FeedbackTargetResolver`. */
export interface CommentFeedbackTarget {
  readonly feedbackId: string;
  readonly postId?: string;
  readonly groupId?: string;
  readonly isReel?: boolean;
  readonly url?: string;
  readonly tracking?: string | null;
  readonly encryptedTracking?: string;
}

/** Optional callback interface allowing callers/posts domain to resolve target feedback IDs without cross-domain imports. */
export type FeedbackTargetResolver = (
  targetId: string,
  options?: { readonly groupId?: string; readonly isReel?: boolean; readonly signal?: AbortSignal },
) => Promise<CommentFeedbackTarget | string | undefined>;

/** Attachment item accepted in comment creation and reply inputs. */
export interface CommentAttachmentInput {
  readonly media?: { readonly id: string; readonly message?: { readonly text: string } };
  readonly video?: { readonly id: string; readonly notify_when_processed?: boolean };
}

/** Optional callback interface supplying pre-uploaded comment attachments without importing media modules. */
export type CommentAttachmentUploader = () => Promise<readonly CommentAttachmentInput[]>;

/** Parameters controlling paginated comment listing on a post, reel, or feedback token. */
export interface ListCommentsInput {
  readonly postId: string;
  readonly feedbackId?: string;
  readonly cursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
  readonly groupId?: string;
  readonly intentToken?: string;
  readonly feedLocation?: string;
  readonly focusCommentId?: string;
  readonly useRootOnFirstPage?: boolean;
  readonly resetOnInvalidFirstCursor?: boolean;
  readonly resolveTarget?: FeedbackTargetResolver;
}

/** Paginated result returned by `listComments`. */
export interface ListCommentsResult extends PaginateCursorResult<CommentItem> {
  readonly feedbackId: string;
}

/** Input payload for creating a top-level comment on a post, photo, group post, or reel. */
export interface CreateCommentInput {
  readonly postId: string;
  readonly feedbackId?: string;
  readonly message?: string;
  readonly spin?: boolean | SpinTextOptions;
  readonly resolveMentionName?: MentionNameResolver;
  readonly photoId?: string;
  readonly videoId?: string;
  readonly photoIds?: readonly string[];
  readonly videoIds?: readonly string[];
  readonly attachments?: readonly CommentAttachmentInput[];
  /** Optional raw attachment path/URL list; when provided with only blank entries, `uploadAttachment` is skipped. */
  readonly attachmentSources?: readonly (string | null | undefined)[];
  readonly uploadAttachment?: CommentAttachmentUploader;
  readonly groupId?: string;
  readonly isReel?: boolean;
  readonly isPhoto?: boolean;
  readonly feedLocation?: string;
  readonly tracking?: string | null;
  readonly encryptedTracking?: string;
  readonly originUrl?: string;
  readonly resolveTarget?: FeedbackTargetResolver;
}

/** Input payload for replying to an existing comment. */
export interface ReplyCommentInput {
  readonly postId: string;
  readonly commentId: string;
  readonly feedbackId?: string;
  readonly message?: string;
  readonly spin?: boolean | SpinTextOptions;
  readonly resolveMentionName?: MentionNameResolver;
  readonly photoId?: string;
  readonly videoId?: string;
  readonly photoIds?: readonly string[];
  readonly videoIds?: readonly string[];
  readonly attachments?: readonly CommentAttachmentInput[];
  /** Optional raw attachment path/URL list; when provided with only blank entries, `uploadAttachment` is skipped. */
  readonly attachmentSources?: readonly (string | null | undefined)[];
  readonly uploadAttachment?: CommentAttachmentUploader;
  readonly groupId?: string;
  readonly isReel?: boolean;
  readonly feedLocation?: string;
  readonly originUrl?: string;
  readonly allowedPermalinkHosts?: readonly string[];
  /** When `true` and `ctx.page.goto` is available, navigates to the comment target unless already on it. */
  readonly navigateToTarget?: boolean;
  readonly resolveTarget?: FeedbackTargetResolver;
}

/** Input payload for creating an anonymous group comment under an anonymous actor ID. */
export interface CreateAnonymousCommentInput {
  readonly postId: string;
  readonly groupId: string;
  readonly anonymousActorId: string;
  readonly feedbackId?: string;
  readonly message?: string;
  readonly spin?: boolean | SpinTextOptions;
  readonly resolveMentionName?: MentionNameResolver;
  readonly photoId?: string;
  readonly videoId?: string;
  readonly photoIds?: readonly string[];
  readonly videoIds?: readonly string[];
  readonly attachments?: readonly CommentAttachmentInput[];
  /** Optional raw attachment path/URL list; when provided with only blank entries, `uploadAttachment` is skipped. */
  readonly attachmentSources?: readonly (string | null | undefined)[];
  readonly uploadAttachment?: CommentAttachmentUploader;
  readonly resolveTarget?: FeedbackTargetResolver;
}

/** Input payload for posting a livestream comment (and optionally pinning it). */
export interface CommentLivestreamInput {
  readonly livestreamId: string;
  readonly feedbackId?: string;
  readonly message: string;
  readonly spin?: boolean | SpinTextOptions;
  readonly resolveMentionName?: MentionNameResolver;
  readonly timestampSeconds?: number;
  readonly vodTimestamp?: number;
  readonly mode?: 'quick' | 'post';
  readonly pin?: boolean;
  readonly resolveTarget?: FeedbackTargetResolver;
}

/** Input payload for pinning an existing comment on a livestream video. */
export interface PinLivestreamCommentInput {
  readonly commentId: string;
  readonly videoId: string;
  readonly videoTimeOffset?: number;
}

/** Input payload for publishing an already-uploaded video comment asset. */
export interface PublishVideoCommentInput {
  readonly videoId: string;
  readonly actorId?: string;
  readonly source?: string;
  readonly entryPoint?: string;
}

/** Normalized result returned across comment write mutations. */
export interface CommentWriteResult {
  readonly commentId?: string;
  readonly legacyId?: string;
  readonly feedbackId: string;
  readonly clientMutationId: string;
  readonly pinnedCommentId?: string;
  readonly raw: ExecutionResult<unknown>;
}
