import type { ExecutionResult } from '../core/transport/graph-executor.js';
import type { DomainCallOptions, DomainContext } from '../domains/_shared/context.js';
import * as commentsFn from '../domains/comments/index.js';
import type {
  CommentLivestreamInput,
  CommentWriteResult,
  CreateAnonymousCommentInput,
  CreateCommentInput,
  ListCommentsInput,
  ListCommentsResult,
  PinLivestreamCommentInput,
  PublishVideoCommentInput,
  ReplyCommentInput,
} from '../domains/comments/index.js';
import * as mediaFn from '../domains/media/index.js';
import type {
  CheckpointMediaUploadResult,
  CopyrightPrecheckOptions,
  CopyrightPrecheckResult,
  DownloadedMedia,
  DownloadMediaOptions,
  MediaFileGuardOptions,
  ResolveRedirectOptions,
  SafeMediaFile,
  UploadCheckpointMediaInput,
  UploadedPhoto,
  UploadedVideo,
  UploadPhotoInput,
  UploadVideoInput,
  VideoReceiveOptions,
  VideoTransferOptions,
  VideoTransferReceipt,
  VideoUploadSession,
  VideoUploadStartOptions,
} from '../domains/media/index.js';
import * as postsFn from '../domains/posts/index.js';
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
} from '../domains/posts/index.js';

/** Media validation, photo/video upload, and download API bound directly to `DomainContext`. */
export class UploadApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public readSafeMediaFile(filePath: string, options?: MediaFileGuardOptions): Promise<SafeMediaFile> {
    return mediaFn.readSafeMediaFile(filePath, options);
  }
  public uploadImage(input: UploadPhotoInput, callOpts?: DomainCallOptions): Promise<UploadedPhoto> {
    return mediaFn.uploadPhoto(this.#ctx, input, callOpts);
  }
  public uploadImages(inputs: readonly UploadPhotoInput[], callOpts?: DomainCallOptions): Promise<UploadedPhoto[]> {
    return mediaFn.uploadPhotos(this.#ctx, inputs, callOpts);
  }
  public uploadCheckpointImage(input: UploadCheckpointMediaInput, callOpts?: DomainCallOptions): Promise<CheckpointMediaUploadResult> {
    return mediaFn.uploadCheckpointMedia(this.#ctx, input, callOpts);
  }
  public uploadVideo(input: UploadVideoInput, callOpts?: DomainCallOptions): Promise<UploadedVideo> {
    return mediaFn.uploadVideo(this.#ctx, input, callOpts);
  }
  public startVideoUpload(options: VideoUploadStartOptions, callOpts?: DomainCallOptions): Promise<VideoUploadSession> {
    return mediaFn.startVideoUpload(this.#ctx, options, callOpts);
  }
  public transferVideoBytes(session: VideoUploadSession, bytes: Buffer, options?: VideoTransferOptions, callOpts?: DomainCallOptions): Promise<VideoTransferReceipt> {
    return mediaFn.transferVideoBytes(this.#ctx, session, bytes, options, callOpts);
  }
  public receiveVideoUpload(session: VideoUploadSession, receiptHandle: string, options?: VideoReceiveOptions): Promise<string> {
    return mediaFn.receiveVideoUpload(this.#ctx, session, receiptHandle, options);
  }
  public checkCopyright(videoId: string, options?: CopyrightPrecheckOptions, callOpts?: DomainCallOptions): Promise<CopyrightPrecheckResult> {
    return mediaFn.checkCopyrightPrecheck(this.#ctx, videoId, options, callOpts);
  }
  public downloadMedia(url: string, options: DownloadMediaOptions): Promise<DownloadedMedia> {
    return mediaFn.downloadMediaFromUrl(this.#ctx, url, options);
  }
  /** Follows HTTP 3xx redirects using `HEAD` (falling back once to `GET`; see `UtilsApi.resolveRedirectUrl` for HEAD-only). */
  public resolveRedirectUrl(url: string, options?: ResolveRedirectOptions): Promise<string> {
    return mediaFn.resolveRedirectUrl(this.#ctx, url, options);
  }
  public isMediaUrlExpired(rawUrl: string, nowMs?: number, bufferMs?: number): boolean {
    return mediaFn.isMediaUrlExpired(rawUrl, nowMs, bufferMs);
  }
}

/** Publishing, reels, feed scanning, marketplace, and post management API bound directly to `DomainContext`. */
export class PostApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public postToPersonal(input: PublishPersonalPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishPersonalPost(this.#ctx, input, callOpts);
  }
  public postToGroup(input: PublishGroupPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishGroupPost(this.#ctx, input, callOpts);
  }
  public postBusiness(input: PublishBusinessPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishBusinessPost(this.#ctx, input, callOpts);
  }
  public postStory(input: PublishStoryInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishStory(this.#ctx, input, callOpts);
  }
  /** Updates story privacy via `posts.setStoryAudienceMode` and/or `posts.setStoryCustomParticipants`, returning `void` (see `StoryApi.updateStoryPrivacy` for `interactions.changeStoryPrivacy`). */
  public updateStoryPrivacy(input: UpdateStoryPrivacyInput, callOpts?: DomainCallOptions): Promise<void> {
    return postsFn.updateStoryPrivacy(this.#ctx, input, callOpts);
  }
  public getMarketplaceId(latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<string | undefined> {
    return postsFn.resolveMarketplaceId(this.#ctx, latitude, longitude, callOpts);
  }
  public postMarket(input: PublishMarketplaceInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishMarketplaceListing(this.#ctx, input, callOpts);
  }
  public crossPostMarket(itemId: string, groupIds: readonly string[], callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return postsFn.crossPostMarketplaceListing(this.#ctx, itemId, groupIds, callOpts);
  }
  public postReel(input: PublishReelInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishReel(this.#ctx, input, callOpts);
  }
  public postBusinessReel(input: PublishReelInput & { readonly pageId: string }, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishBusinessReel(this.#ctx, input, callOpts);
  }
  public getReelInfo(videoId: string, options?: { readonly pageId?: string }, callOpts?: DomainCallOptions): Promise<ReelInfo> {
    return postsFn.getReelInfo(this.#ctx, videoId, options, callOpts);
  }
  public scanFeed(source: FeedSource, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listFeed(this.#ctx, source, input, callOpts);
  }
  public scanNewsFeed(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listNewsFeed(this.#ctx, input, callOpts);
  }
  public scanProfilePosts(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listProfilePosts(this.#ctx, targetId, input, callOpts);
  }
  public scanGroupPosts(groupId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listGroupPosts(this.#ctx, groupId, input, callOpts);
  }
  public scanPostsByKeyword(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.searchPosts(this.#ctx, keyword, input, callOpts);
  }
  public scanVideosByKeyword(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.searchVideos(this.#ctx, keyword, input, callOpts);
  }
  public scanProfilePostsByKeyword(targetId: string, keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.searchProfilePosts(this.#ctx, targetId, keyword, input, callOpts);
  }
  public scanReels(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listReelsFeed(this.#ctx, input, callOpts);
  }
  public scanProfileReels(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listProfileReels(this.#ctx, targetId, input, callOpts);
  }
  public scanProfileImages(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listProfilePhotos(this.#ctx, targetId, input, callOpts);
  }
  public scanMarketByKeyword(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.searchMarketplace(this.#ctx, keyword, input, callOpts);
  }
  public scanActivityPosts(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return postsFn.listActivityPosts(this.#ctx, input, callOpts);
  }
  public getPostInfo(postId: string, options?: { readonly actorId?: string }, callOpts?: DomainCallOptions): Promise<PostDetail> {
    return postsFn.getPostInfo(this.#ctx, postId, options, callOpts);
  }
  public getPostsInfo(postIds: readonly string[], options?: { readonly delayMs?: number }, callOpts?: DomainCallOptions): Promise<PostDetail[]> {
    return postsFn.getPostsInfoBatch(this.#ctx, postIds, options, callOpts);
  }
  public editPostDate(input: BackdatePostInput, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return postsFn.editPostDate(this.#ctx, input, callOpts);
  }
  public deletePosts(postIds: readonly string[], callOpts?: DomainCallOptions): Promise<boolean> {
    return postsFn.deletePosts(this.#ctx, postIds, callOpts);
  }
  public editPostPrivacy(postIds: readonly string[], privacyInput?: Readonly<Record<string, unknown>>, callOpts?: DomainCallOptions): Promise<boolean> {
    return postsFn.setPostsPrivacy(this.#ctx, postIds, privacyInput, callOpts);
  }
  public deleteAllAccountPosts(options?: { readonly maxPages?: number; readonly maxItems?: number }, callOpts?: DomainCallOptions): Promise<boolean> {
    return postsFn.deleteAllActivityPosts(this.#ctx, options, callOpts);
  }
  public scanMarketInfo(listingId: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return postsFn.getMarketplaceListingInfo(this.#ctx, listingId, callOpts);
  }
  public markMarketListingsSeen(listingIds: readonly string[], callOpts?: DomainCallOptions): Promise<MarketplaceSeenResult[]> {
    return postsFn.markMarketplaceListingsSeen(this.#ctx, listingIds, callOpts);
  }
  public setMarketLocation(latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return postsFn.setMarketplaceLocation(this.#ctx, latitude, longitude, callOpts);
  }
  public scanLocationSuggestions(query: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
    return postsFn.searchLocationSuggestions(this.#ctx, query, callOpts);
  }
  public searchTagSuggestion(keyword: string, profileId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
    return postsFn.searchTagSuggestions(this.#ctx, keyword, profileId, callOpts);
  }
  public getComposerPresets(callOpts?: DomainCallOptions): Promise<unknown> {
    return postsFn.getComposerPresets(this.#ctx, callOpts);
  }
  public getLinkPreview(url: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return postsFn.getLinkPreview(this.#ctx, url, callOpts);
  }
  public getHighlightGroupInfo(postId: string, groupId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
    return postsFn.getGroupHighlightMentions(this.#ctx, postId, groupId, callOpts);
  }
  /** Updates active account UI locale via `misc.setLocale` and returns the raw `ExecutionResult` (distinct from `UtilsApi.changeLanguage` / `SettingApi.changeLanguage`). */
  public setLocale(locale: string, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return postsFn.setLocale(this.#ctx, locale, callOpts);
  }
}

/** Comment creation, listing, and livestream pinning API bound directly to `DomainContext`. */
export class CommentApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public scanComments(input: ListCommentsInput, options?: DomainCallOptions): Promise<ListCommentsResult> {
    return commentsFn.listComments(this.#ctx, input, options);
  }
  public commentPost(input: CreateCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return commentsFn.createComment(this.#ctx, input, options);
  }
  public replyComment(input: ReplyCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return commentsFn.replyComment(this.#ctx, input, options);
  }
  public commentPostAnonymous(input: CreateAnonymousCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return commentsFn.commentAnonymous(this.#ctx, input, options);
  }
  public commentLivestream(input: CommentLivestreamInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return commentsFn.commentLivestream(this.#ctx, input, options);
  }
  public pinCommentLivestream(input: PinLivestreamCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return commentsFn.pinLivestreamComment(this.#ctx, input, options);
  }
  public commentVideo(input: PublishVideoCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return commentsFn.publishVideoComment(this.#ctx, input, options);
  }
}
