import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import type { PaginateCursorResult } from '../_shared/pagination.js';
import type { MentionNameResolver, MentionRange, SpinTextOptions } from '../_shared/text.js';
import type { MediaAttachment } from '../media/types.js';

/** Audience privacy states accepted by personal, reel, and story publishing operations. */
export type PostPrivacy = 'EVERYONE' | 'ALL_FRIENDS' | 'SELF' | 'CUSTOM' | (string & {});

/** Structured rich message input supporting optional spintax, keycaps, and `@[id]` mentions. */
export interface RichPostMessageInput {
  readonly text: string;
  readonly ranges?: readonly MentionRange[];
  readonly resolveMentionName?: MentionNameResolver;
  readonly spin?: boolean | SpinTextOptions;
  readonly convertKeycaps?: boolean;
}

/** Input message accepted across post, reel, and story publishers. */
export type PostMessageInput = string | RichPostMessageInput;

/** Normalized wire message payload (`text` + `ranges` + optional rich blocks). */
export interface FormattedPostPayload {
  readonly text: string;
  readonly ranges: readonly MentionRange[];
  readonly composedTextJson: string;
}

/** Input parameters for publishing a personal timeline post. */
export interface PublishPersonalPostInput {
  readonly message?: PostMessageInput;
  readonly attachments?: readonly MediaAttachment[];
  readonly tagFriendIds?: readonly string[];
  readonly presetId?: string;
  readonly placeId?: string;
  readonly privacy?: PostPrivacy;
}

/** Input parameters for publishing a group post (standard or anonymous). */
export interface PublishGroupPostInput {
  readonly groupId: string;
  readonly message?: PostMessageInput;
  readonly attachments?: readonly MediaAttachment[];
  readonly tagFriendIds?: readonly string[];
  readonly presetId?: string;
  readonly anonymous?: boolean;
  readonly anonymousActorId?: string;
}

/** Input parameters for publishing or scheduling a business page post. */
export interface PublishBusinessPostInput {
  readonly pageId: string;
  readonly message?: PostMessageInput;
  readonly attachments?: readonly MediaAttachment[];
  readonly videoId?: string;
  readonly thumbnailFileId?: string;
  readonly title?: string;
  readonly scheduledPublishTime?: number;
  readonly entryPoint?: string;
}

/** Input parameters for publishing an ephemeral story. */
export interface PublishStoryInput {
  readonly message?: PostMessageInput;
  readonly attachments?: readonly MediaAttachment[];
  readonly fontId?: string;
  readonly presetId?: string;
  readonly callToAction?: Readonly<Record<string, unknown>>;
}

/** Options for updating story audience mode and custom participants. */
export interface UpdateStoryPrivacyInput {
  readonly audienceMode?: string;
  readonly customParticipantIds?: readonly string[];
}

/** Supported marketplace listing verticals. */
export type MarketplaceListingKind = 'product' | 'vehicle' | 'property';

/** Vehicle-specific attributes required when `kind === 'vehicle'`. */
export interface MarketplaceVehicleDetails {
  readonly category: string;
  readonly make: string;
  readonly model: string;
  readonly year: number;
  readonly mileage?: string;
}

/** Input parameters for creating a marketplace listing. */
export interface PublishMarketplaceInput {
  readonly kind?: MarketplaceListingKind;
  readonly marketId?: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly title: string;
  readonly price: number;
  readonly currency?: string;
  readonly description: string;
  readonly photoIds: readonly string[];
  readonly condition?: string;
  readonly categoryId: string;
  readonly vehicle?: MarketplaceVehicleDetails;
  readonly propertyMetadata?: Readonly<Record<string, unknown>>;
}

/** Unified normalized result returned by publishing mutations. */
export interface PublishPostResult {
  readonly postId?: string;
  readonly videoId?: string;
  readonly feedbackId?: string;
  readonly pending?: boolean;
  readonly actorId?: string;
  readonly raw: ExecutionResult<unknown>;
}

/** Optional affiliate link metadata for reel publishing. */
export interface ReelAffiliateInput {
  readonly url: string;
  readonly customTitle?: string;
  readonly enablePaidPartnershipLabel?: boolean;
}

/** Input parameters for publishing a short-form reel post. */
export interface PublishReelInput {
  readonly attachments?: readonly MediaAttachment[];
  readonly videoId?: string;
  readonly caption?: PostMessageInput;
  readonly tagFriendIds?: readonly string[];
  readonly privacy?: PostPrivacy;
  readonly actorId?: string;
  readonly affiliate?: ReelAffiliateInput;
  readonly scheduledPublishTime?: number;
  readonly placements?: readonly string[];
  readonly thumbnailFileId?: string;
}

/** Resolved status and identifiers for a published reel/video. */
export interface ReelInfo {
  readonly videoId: string;
  readonly ready: boolean;
  readonly actorId?: string;
  readonly feedbackId?: string;
  readonly playableUrl?: string;
  readonly raw: unknown;
}

/** Supported feed and search sources for `listFeed`. */
export type FeedSource =
  | 'news_feed'
  | 'profile'
  | 'group'
  | 'search_posts'
  | 'search_videos'
  | 'search_profile_posts'
  | 'reels_feed'
  | 'profile_reels'
  | 'profile_photos'
  | 'marketplace_search'
  | 'activity_log';

/** Normalized feed story or media item extracted from paginated GraphQL queries. */
export interface FeedItem {
  readonly id: string;
  readonly feedbackId?: string;
  readonly actorId?: string;
  readonly actorName?: string;
  readonly message?: string;
  readonly permalink?: string;
  readonly createdAt?: number;
  readonly raw: Record<string, unknown>;
}

/** Query parameters and pagination limits for `listFeed`. */
export interface ListFeedInput {
  readonly targetId?: string;
  readonly keyword?: string;
  readonly filters?: readonly string[];
  readonly collectionToken?: string;
  readonly latitude?: number;
  readonly longitude?: number;
  readonly radiusKm?: number;
  readonly count?: number;
  readonly cursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
  readonly resetOnInvalidFirstCursor?: boolean;
}

/** Paginated result returned by `listFeed`. */
export type FeedListResult = PaginateCursorResult<FeedItem>;

/** Detailed metadata extracted for a single post target. */
export interface PostDetail {
  readonly postId: string;
  readonly feedbackId?: string;
  readonly actorId?: string;
  readonly message?: string;
  readonly tracking?: string;
  readonly encryptedTracking?: string;
  readonly permalink?: string;
  readonly raw: unknown;
}

/** Input parameters for backdating an existing post. */
export interface BackdatePostInput {
  readonly postId: string;
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour?: number;
  readonly minute?: number;
}

/** Supported bulk actions in `posts.bulkAction`. */
export type ActivityBulkAction = 'MOVE_TO_TRASH' | 'EDIT_PRIVACY';

/** Result returned when marking a marketplace listing as seen. */
export interface MarketplaceSeenResult {
  readonly productItemId: string;
  readonly seen: boolean;
  readonly raw: unknown;
}

/** Composer suggestion item for location, tag, or group mentions lookup. */
export interface ComposerSuggestionItem {
  readonly id: string;
  readonly name: string;
  readonly subtitle?: string;
  readonly raw: Record<string, unknown>;
}
