import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import type { PaginateCursorResult } from '../_shared/pagination.js';
import type { MentionNameResolver, SpinTextOptions } from '../_shared/text.js';

/** Canonical upstream reaction type IDs keyed by standard reaction label. */
export const REACTION_TYPE_IDS = {
  like: '1635855486666999',
  love: '1678524932434102',
  wow: '478547315650144',
  haha: '115940658764963',
  sorry: '908563459236466',
  anger: '444813342392137',
  support: '613557422527858',
} as const;

/** Canonical story lightweight reaction emojis keyed by standard reaction label. */
export const STORY_REACTION_EMOJIS = {
  like: '👍',
  love: '❤️',
  support: '🤗',
  haha: '😆',
  wow: '😮',
  sorry: '😢',
  anger: '😡',
} as const;

/** Canonical reaction name supported by `REACTION_TYPE_IDS`. */
export type CanonicalReactionType = keyof typeof REACTION_TYPE_IDS;

/** Accepted reaction inputs including aliases (`sad`, `angry`, `care`) and `'random'`. */
export type ReactionType = CanonicalReactionType | 'sad' | 'angry' | 'care' | 'random';

/** Optional target feedback resolver allowing callers/posts domain to resolve feedback metadata without cross-domain imports. */
export type InteractionTargetResolver = (
  targetId: string,
  options?: { readonly groupId?: string; readonly isReel?: boolean; readonly signal?: AbortSignal },
) => Promise<
  | string
  | {
      readonly feedbackId: string;
      readonly tracking?: string | null;
      readonly encryptedTracking?: string;
      readonly url?: string;
    }
  | undefined
>;

/** Optional share target resolver supplying `shareType` and `encryptedTracking` without importing posts/media. */
export type ShareTargetResolver = (
  postId: string,
  options?: { readonly signal?: AbortSignal },
) => Promise<{ readonly shareType?: string; readonly encryptedTracking?: string } | undefined>;

/** Input payload for reacting to a post or arbitrary feedback target. */
export interface ReactPostInput {
  readonly targetId: string;
  readonly reaction: ReactionType;
  readonly feedbackId?: string;
  readonly groupId?: string;
  readonly tracking?: string | null;
  readonly encryptedTracking?: string;
  readonly originUrl?: string;
  readonly random?: () => number;
  readonly resolveTarget?: InteractionTargetResolver;
}

/** Input payload for reacting to a comment by post/comment IDs, composite token, or permalink. */
export interface ReactCommentInput {
  readonly postId: string;
  readonly commentId: string;
  readonly reaction: ReactionType;
  readonly feedbackId?: string;
  readonly originUrl?: string;
  readonly allowedPermalinkHosts?: readonly string[];
  readonly random?: () => number;
  readonly resolveTarget?: InteractionTargetResolver;
}

/** Input payload for reacting to a reel. */
export interface ReactReelInput {
  readonly reelId: string;
  readonly reaction: ReactionType;
  readonly feedbackId?: string;
  readonly encryptedTracking?: string;
  readonly originUrl?: string;
  readonly random?: () => number;
  readonly resolveTarget?: InteractionTargetResolver;
}

/** Result returned by reaction mutations. */
export interface ReactionResult {
  readonly feedbackId: string;
  readonly reactionType: CanonicalReactionType;
  readonly reactionId: string;
  readonly clientMutationId: string;
  readonly reactionCount?: number;
  readonly raw: ExecutionResult<unknown>;
}

/** Input parameters for paginated reaction listing (`listReactions`). */
export interface ListReactionsInput {
  readonly targetId: string;
  readonly feedbackId?: string;
  readonly reactionType?: Exclude<ReactionType, 'random'>;
  readonly count?: number;
  readonly cursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
  readonly resetOnInvalidFirstCursor?: boolean;
  readonly resolveTarget?: InteractionTargetResolver;
}

/** Normalized reactor profile returned by `listReactions`. */
export interface ReactorItem {
  readonly id: string;
  readonly name?: string;
  readonly url?: string;
  readonly profilePictureUrl?: string;
  readonly reactionType?: string;
  readonly raw: Record<string, unknown>;
}

/** Paginated result returned by `listReactions`. */
export interface ListReactionsResult extends PaginateCursorResult<ReactorItem> {
  readonly feedbackId: string;
}

/** Privacy base states accepted when sharing to personal wall. */
export type ShareAudiencePrivacy = 'EVERYONE' | 'FRIENDS' | 'SELF';

/** Input payload for sharing a post or photo onto the actor's wall/timeline. */
export interface ShareWallInput {
  readonly postId: string;
  readonly message?: string;
  readonly spin?: boolean | SpinTextOptions;
  readonly resolveMentionName?: MentionNameResolver;
  readonly shareType?: string;
  readonly shareScrapeData?: string;
  readonly encryptedTracking?: string;
  readonly privacy?: ShareAudiencePrivacy;
  readonly resolveShareTarget?: ShareTargetResolver;
}

/** Input payload for sharing a post or photo into a target group. */
export interface ShareGroupInput {
  readonly groupId: string;
  readonly postId: string;
  readonly message?: string;
  readonly spin?: boolean | SpinTextOptions;
  readonly resolveMentionName?: MentionNameResolver;
  readonly shareType?: string;
  readonly shareScrapeData?: string;
  readonly resolveShareTarget?: ShareTargetResolver;
}

/** Input payload for resharing a post or photo to the actor's story. */
export interface ShareStoryInput {
  readonly ownerId: string;
  readonly postId: string;
  readonly isPhoto?: boolean;
}

/** Result returned by share mutations. */
export interface ShareResult {
  readonly storyId?: string;
  readonly postId?: string;
  readonly clientMutationId: string;
  readonly raw: ExecutionResult<unknown>;
}

/** Input parameters for paginated reshare listing (`listReshares`). */
export interface ListResharesInput {
  readonly postId: string;
  readonly feedbackId?: string;
  readonly count?: number;
  readonly cursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
  readonly resetOnInvalidFirstCursor?: boolean;
  readonly resolveTarget?: InteractionTargetResolver;
}

/** Normalized reshare node returned by `listReshares`. */
export interface ReshareItem {
  readonly id: string;
  readonly postId?: string;
  readonly url?: string;
  readonly authorId?: string;
  readonly authorName?: string;
  readonly messageText?: string;
  readonly createdTime?: number;
  readonly raw: Record<string, unknown>;
}

/** Paginated result returned by `listReshares`. */
export interface ListResharesResult extends PaginateCursorResult<ReshareItem> {
  readonly feedbackId: string;
}

/** Input payload for replying to a story with text. */
export interface ReplyStoryInput {
  readonly storyId: string;
  readonly message: string;
  readonly spin?: boolean | SpinTextOptions;
  readonly resolveMentionName?: MentionNameResolver;
}

/** Input payload for sending a lightweight emoji reaction to a story. */
export interface ReactStoryInput {
  readonly storyId: string;
  readonly reaction: ReactionType | string;
  readonly random?: () => number;
}

/** Input payload for marking a story card seen inside a bucket. */
export interface MarkStorySeenInput {
  readonly bucketId: string;
  readonly storyId: string;
}

/** Input payload for updating story audience privacy mode and optional custom participant IDs. */
export interface UpdateStoryPrivacyInput {
  readonly audienceMode: 'PUBLIC' | 'FRIENDS' | 'CUSTOM' | string;
  readonly customParticipantIds?: readonly string[];
}

/** Result returned by story interaction mutations. */
export interface StoryActionResult {
  readonly storyId?: string;
  readonly clientMutationId: string;
  readonly raw: ExecutionResult<unknown>;
}
