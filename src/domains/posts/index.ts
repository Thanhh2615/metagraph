import type { ExecutionResult } from '../../core/transport/graph-executor.js';
import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import {
  listActivityPosts,
  listFeed,
  listGroupPosts,
  listNewsFeed,
  listProfilePhotos,
  listProfilePosts,
  listProfileReels,
  listReelsFeed,
  searchMarketplace,
  searchPosts,
  searchProfilePosts,
  searchVideos,
} from './feed.js';
import {
  deleteAllActivityPosts,
  deletePosts,
  editPostDate,
  getComposerPresets,
  getGroupHighlightMentions,
  getLinkPreview,
  getMarketplaceListingInfo,
  getPostInfo,
  getPostsInfoBatch,
  markMarketplaceListingsSeen,
  searchLocationSuggestions,
  searchTagSuggestions,
  setLocale,
  setMarketplaceLocation,
  setPostsPrivacy,
} from './manage.js';
import {
  crossPostMarketplaceListing,
  publishBusinessPost,
  publishGroupPost,
  publishMarketplaceListing,
  publishPersonalPost,
  publishStory,
  resolveMarketplaceId,
  updateStoryPrivacy,
} from './publish.js';
import { getReelInfo, publishBusinessReel, publishReel } from './reels.js';
import type {
  BackdatePostInput,
  ComposerSuggestionItem,
  FeedListResult,
  FeedSource,
  ListFeedInput,
  MarketplaceSeenResult,
  PostDetail,
  PublishBusinessPostInput,
  PublishGroupPostInput,
  PublishMarketplaceInput,
  PublishPersonalPostInput,
  PublishPostResult,
  PublishReelInput,
  PublishStoryInput,
  ReelInfo,
  UpdateStoryPrivacyInput,
} from './types.js';

export type {
  ActivityBulkAction,
  BackdatePostInput,
  ComposerSuggestionItem,
  FeedItem,
  FeedListResult,
  FeedSource,
  FormattedPostPayload,
  ListFeedInput,
  MarketplaceListingKind,
  MarketplaceSeenResult,
  MarketplaceVehicleDetails,
  PostDetail,
  PostMessageInput,
  PostPrivacy,
  PublishBusinessPostInput,
  PublishGroupPostInput,
  PublishMarketplaceInput,
  PublishPersonalPostInput,
  PublishPostResult,
  PublishReelInput,
  PublishStoryInput,
  ReelAffiliateInput,
  ReelInfo,
  RichPostMessageInput,
  UpdateStoryPrivacyInput,
} from './types.js';
export {
  crossPostMarketplaceListing,
  extractPublishPostResult,
  formatPostMessagePayload,
  publishBusinessPost,
  publishGroupPost,
  publishMarketplaceListing,
  publishPersonalPost,
  publishStory,
  resolveMarketplaceId,
  resolvePostActorId,
  updateStoryPrivacy,
} from './publish.js';
export { getReelInfo, publishBusinessReel, publishReel } from './reels.js';
export {
  listActivityPosts,
  listFeed,
  listGroupPosts,
  listNewsFeed,
  listProfilePhotos,
  listProfilePosts,
  listProfileReels,
  listReelsFeed,
  searchMarketplace,
  searchPosts,
  searchProfilePosts,
  searchVideos,
} from './feed.js';
export {
  deleteAllActivityPosts,
  deletePosts,
  editPostDate,
  getComposerPresets,
  getGroupHighlightMentions,
  getLinkPreview,
  getMarketplaceListingInfo,
  getPostInfo,
  getPostsInfoBatch,
  markMarketplaceListingsSeen,
  searchLocationSuggestions,
  searchTagSuggestions,
  setLocale,
  setMarketplaceLocation,
  setPostsPrivacy,
} from './manage.js';

/** Bound facade exposing publishing, reels, feed scanning, marketplace, and post management APIs. */
export interface PostsDomain {
  publishPersonalPost(input: PublishPersonalPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult>;
  publishGroupPost(input: PublishGroupPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult>;
  publishBusinessPost(input: PublishBusinessPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult>;
  publishStory(input: PublishStoryInput, callOpts?: DomainCallOptions): Promise<PublishPostResult>;
  updateStoryPrivacy(input: UpdateStoryPrivacyInput, callOpts?: DomainCallOptions): Promise<void>;
  resolveMarketplaceId(latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<string | undefined>;
  publishMarketplaceListing(input: PublishMarketplaceInput, callOpts?: DomainCallOptions): Promise<PublishPostResult>;
  crossPostMarketplaceListing(itemId: string, groupIds: readonly string[], callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>>;
  publishReel(input: PublishReelInput, callOpts?: DomainCallOptions): Promise<PublishPostResult>;
  publishBusinessReel(input: PublishReelInput & { readonly pageId: string }, callOpts?: DomainCallOptions): Promise<PublishPostResult>;
  getReelInfo(videoId: string, options?: { readonly pageId?: string }, callOpts?: DomainCallOptions): Promise<ReelInfo>;
  listFeed(source: FeedSource, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  listNewsFeed(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  listProfilePosts(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  listGroupPosts(groupId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  searchPosts(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  searchVideos(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  searchProfilePosts(targetId: string, keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  listReelsFeed(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  listProfileReels(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  listProfilePhotos(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  searchMarketplace(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  listActivityPosts(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult>;
  getPostInfo(postId: string, options?: { readonly actorId?: string }, callOpts?: DomainCallOptions): Promise<PostDetail>;
  getPostsInfoBatch(postIds: readonly string[], options?: { readonly delayMs?: number }, callOpts?: DomainCallOptions): Promise<PostDetail[]>;
  editPostDate(input: BackdatePostInput, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>>;
  deletePosts(postIds: readonly string[], callOpts?: DomainCallOptions): Promise<boolean>;
  setPostsPrivacy(postIds: readonly string[], privacyInput?: Readonly<Record<string, unknown>>, callOpts?: DomainCallOptions): Promise<boolean>;
  deleteAllActivityPosts(options?: { readonly maxPages?: number; readonly maxItems?: number }, callOpts?: DomainCallOptions): Promise<boolean>;
  getMarketplaceListingInfo(listingId: string, callOpts?: DomainCallOptions): Promise<unknown>;
  markMarketplaceListingsSeen(listingIds: readonly string[], callOpts?: DomainCallOptions): Promise<MarketplaceSeenResult[]>;
  setMarketplaceLocation(latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>>;
  searchLocationSuggestions(query: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]>;
  searchTagSuggestions(keyword: string, profileId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]>;
  getComposerPresets(callOpts?: DomainCallOptions): Promise<unknown>;
  getLinkPreview(url: string, callOpts?: DomainCallOptions): Promise<unknown>;
  getGroupHighlightMentions(postId: string, groupId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]>;
  setLocale(locale: string, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>>;
}

/** Creates a `DomainContext`-bound `PostsDomain` instance. */
export function createPostsDomain(ctx: DomainContext): PostsDomain {
  return {
    publishPersonalPost: (input, callOpts) => publishPersonalPost(ctx, input, callOpts),
    publishGroupPost: (input, callOpts) => publishGroupPost(ctx, input, callOpts),
    publishBusinessPost: (input, callOpts) => publishBusinessPost(ctx, input, callOpts),
    publishStory: (input, callOpts) => publishStory(ctx, input, callOpts),
    updateStoryPrivacy: (input, callOpts) => updateStoryPrivacy(ctx, input, callOpts),
    resolveMarketplaceId: (lat, lng, callOpts) => resolveMarketplaceId(ctx, lat, lng, callOpts),
    publishMarketplaceListing: (input, callOpts) => publishMarketplaceListing(ctx, input, callOpts),
    crossPostMarketplaceListing: (itemId, groupIds, callOpts) => crossPostMarketplaceListing(ctx, itemId, groupIds, callOpts),
    publishReel: (input, callOpts) => publishReel(ctx, input, callOpts),
    publishBusinessReel: (input, callOpts) => publishBusinessReel(ctx, input, callOpts),
    getReelInfo: (videoId, options, callOpts) => getReelInfo(ctx, videoId, options, callOpts),
    listFeed: (source, input, callOpts) => listFeed(ctx, source, input, callOpts),
    listNewsFeed: (input, callOpts) => listNewsFeed(ctx, input, callOpts),
    listProfilePosts: (targetId, input, callOpts) => listProfilePosts(ctx, targetId, input, callOpts),
    listGroupPosts: (groupId, input, callOpts) => listGroupPosts(ctx, groupId, input, callOpts),
    searchPosts: (keyword, input, callOpts) => searchPosts(ctx, keyword, input, callOpts),
    searchVideos: (keyword, input, callOpts) => searchVideos(ctx, keyword, input, callOpts),
    searchProfilePosts: (targetId, keyword, input, callOpts) => searchProfilePosts(ctx, targetId, keyword, input, callOpts),
    listReelsFeed: (input, callOpts) => listReelsFeed(ctx, input, callOpts),
    listProfileReels: (targetId, input, callOpts) => listProfileReels(ctx, targetId, input, callOpts),
    listProfilePhotos: (targetId, input, callOpts) => listProfilePhotos(ctx, targetId, input, callOpts),
    searchMarketplace: (keyword, input, callOpts) => searchMarketplace(ctx, keyword, input, callOpts),
    listActivityPosts: (input, callOpts) => listActivityPosts(ctx, input, callOpts),
    getPostInfo: (postId, options, callOpts) => getPostInfo(ctx, postId, options, callOpts),
    getPostsInfoBatch: (postIds, options, callOpts) => getPostsInfoBatch(ctx, postIds, options, callOpts),
    editPostDate: (input, callOpts) => editPostDate(ctx, input, callOpts),
    deletePosts: (postIds, callOpts) => deletePosts(ctx, postIds, callOpts),
    setPostsPrivacy: (postIds, privacyInput, callOpts) => setPostsPrivacy(ctx, postIds, privacyInput, callOpts),
    deleteAllActivityPosts: (options, callOpts) => deleteAllActivityPosts(ctx, options, callOpts),
    getMarketplaceListingInfo: (listingId, callOpts) => getMarketplaceListingInfo(ctx, listingId, callOpts),
    markMarketplaceListingsSeen: (listingIds, callOpts) => markMarketplaceListingsSeen(ctx, listingIds, callOpts),
    setMarketplaceLocation: (lat, lng, callOpts) => setMarketplaceLocation(ctx, lat, lng, callOpts),
    searchLocationSuggestions: (query, callOpts) => searchLocationSuggestions(ctx, query, callOpts),
    searchTagSuggestions: (keyword, profileId, callOpts) => searchTagSuggestions(ctx, keyword, profileId, callOpts),
    getComposerPresets: (callOpts) => getComposerPresets(ctx, callOpts),
    getLinkPreview: (url, callOpts) => getLinkPreview(ctx, url, callOpts),
    getGroupHighlightMentions: (postId, groupId, callOpts) => getGroupHighlightMentions(ctx, postId, groupId, callOpts),
    setLocale: (locale, callOpts) => setLocale(ctx, locale, callOpts),
  };
}
