import type { ExecutionResult } from '../core/transport/graph-executor.js';
import type { DomainCallOptions } from '../domains/_shared/context.js';
import type {
  CommentLivestreamInput,
  CommentsDomain,
  CommentWriteResult,
  CreateAnonymousCommentInput,
  CreateCommentInput,
  ListCommentsInput,
  ListCommentsResult,
  PinLivestreamCommentInput,
  PublishVideoCommentInput,
  ReplyCommentInput,
} from '../domains/comments/index.js';
import type {
  CheckpointMediaUploadResult,
  CopyrightPrecheckOptions,
  CopyrightPrecheckResult,
  DownloadedMedia,
  DownloadMediaOptions,
  MediaDomain,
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
import type {
  BackdatePostInput,
  ComposerSuggestionItem,
  FeedListResult,
  FeedSource,
  ListFeedInput,
  MarketplaceSeenResult,
  PostDetail,
  PostsDomain,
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

/** Familiar media validation, photo/video upload, and download API wrapper over `MediaDomain`. */
export class UploadApi {
  readonly #media: MediaDomain;
  public constructor(media: MediaDomain) { this.#media = media; }

  public readSafeMediaFile(filePath: string, options?: MediaFileGuardOptions): Promise<SafeMediaFile> {
    return this.#media.readSafeMediaFile(filePath, options);
  }
  public uploadImage(input: UploadPhotoInput, callOpts?: DomainCallOptions): Promise<UploadedPhoto> {
    return this.#media.uploadPhoto(input, callOpts);
  }
  public uploadImages(inputs: readonly UploadPhotoInput[], callOpts?: DomainCallOptions): Promise<UploadedPhoto[]> {
    return this.#media.uploadPhotos(inputs, callOpts);
  }
  public uploadCheckpointImage(input: UploadCheckpointMediaInput, callOpts?: DomainCallOptions): Promise<CheckpointMediaUploadResult> {
    return this.#media.uploadCheckpointMedia(input, callOpts);
  }
  public uploadVideo(input: UploadVideoInput, callOpts?: DomainCallOptions): Promise<UploadedVideo> {
    return this.#media.uploadVideo(input, callOpts);
  }
  public startVideoUpload(options: VideoUploadStartOptions, callOpts?: DomainCallOptions): Promise<VideoUploadSession> {
    return this.#media.startVideoUpload(options, callOpts);
  }
  public transferVideoBytes(session: VideoUploadSession, bytes: Buffer, options?: VideoTransferOptions, callOpts?: DomainCallOptions): Promise<VideoTransferReceipt> {
    return this.#media.transferVideoBytes(session, bytes, options, callOpts);
  }
  public receiveVideoUpload(session: VideoUploadSession, receiptHandle: string, options?: VideoReceiveOptions): Promise<string> {
    return this.#media.receiveVideoUpload(session, receiptHandle, options);
  }
  public checkCopyright(videoId: string, options?: CopyrightPrecheckOptions, callOpts?: DomainCallOptions): Promise<CopyrightPrecheckResult> {
    return this.#media.checkCopyrightPrecheck(videoId, options, callOpts);
  }
  public downloadMedia(url: string, options: DownloadMediaOptions): Promise<DownloadedMedia> {
    return this.#media.downloadMediaFromUrl(url, options);
  }
  public resolveRedirectUrl(url: string, options?: ResolveRedirectOptions): Promise<string> {
    return this.#media.resolveRedirectUrl(url, options);
  }
  public isMediaUrlExpired(rawUrl: string, nowMs?: number, bufferMs?: number): boolean {
    return this.#media.isMediaUrlExpired(rawUrl, nowMs, bufferMs);
  }
}

/** Familiar publishing, reels, feed scanning, marketplace, and post management API wrapper over `PostsDomain`. */
export class PostApi {
  readonly #posts: PostsDomain;
  public constructor(posts: PostsDomain) { this.#posts = posts; }

  public postToPersonal(input: PublishPersonalPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishPersonalPost(input, callOpts);
  }
  public postToGroup(input: PublishGroupPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishGroupPost(input, callOpts);
  }
  public postBusiness(input: PublishBusinessPostInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishBusinessPost(input, callOpts);
  }
  public postStory(input: PublishStoryInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishStory(input, callOpts);
  }
  public updateStoryPrivacy(input: UpdateStoryPrivacyInput, callOpts?: DomainCallOptions): Promise<void> {
    return this.#posts.updateStoryPrivacy(input, callOpts);
  }
  public getMarketplaceId(latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<string | undefined> {
    return this.#posts.resolveMarketplaceId(latitude, longitude, callOpts);
  }
  public postMarket(input: PublishMarketplaceInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishMarketplaceListing(input, callOpts);
  }
  public crossPostMarket(itemId: string, groupIds: readonly string[], callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return this.#posts.crossPostMarketplaceListing(itemId, groupIds, callOpts);
  }
  public postReel(input: PublishReelInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishReel(input, callOpts);
  }
  public postBusinessReel(input: PublishReelInput & { readonly pageId: string }, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishBusinessReel(input, callOpts);
  }
  public getReelInfo(videoId: string, options?: { readonly pageId?: string }, callOpts?: DomainCallOptions): Promise<ReelInfo> {
    return this.#posts.getReelInfo(videoId, options, callOpts);
  }
  public scanFeed(source: FeedSource, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listFeed(source, input, callOpts);
  }
  public scanNewsFeed(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listNewsFeed(input, callOpts);
  }
  public scanProfilePosts(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listProfilePosts(targetId, input, callOpts);
  }
  public scanGroupPosts(groupId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listGroupPosts(groupId, input, callOpts);
  }
  public scanPostsByKeyword(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.searchPosts(keyword, input, callOpts);
  }
  public scanVideosByKeyword(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.searchVideos(keyword, input, callOpts);
  }
  public scanProfilePostsByKeyword(targetId: string, keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.searchProfilePosts(targetId, keyword, input, callOpts);
  }
  public scanReels(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listReelsFeed(input, callOpts);
  }
  public scanProfileReels(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listProfileReels(targetId, input, callOpts);
  }
  public scanProfileImages(targetId: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listProfilePhotos(targetId, input, callOpts);
  }
  public scanMarketByKeyword(keyword: string, input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.searchMarketplace(keyword, input, callOpts);
  }
  public scanActivityPosts(input?: ListFeedInput, callOpts?: DomainCallOptions): Promise<FeedListResult> {
    return this.#posts.listActivityPosts(input, callOpts);
  }
  public getPostInfo(postId: string, options?: { readonly actorId?: string }, callOpts?: DomainCallOptions): Promise<PostDetail> {
    return this.#posts.getPostInfo(postId, options, callOpts);
  }
  public getPostsInfo(postIds: readonly string[], options?: { readonly delayMs?: number }, callOpts?: DomainCallOptions): Promise<PostDetail[]> {
    return this.#posts.getPostsInfoBatch(postIds, options, callOpts);
  }
  public editPostDate(input: BackdatePostInput, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return this.#posts.editPostDate(input, callOpts);
  }
  public deletePosts(postIds: readonly string[], callOpts?: DomainCallOptions): Promise<boolean> {
    return this.#posts.deletePosts(postIds, callOpts);
  }
  public editPostPrivacy(postIds: readonly string[], privacyInput?: Readonly<Record<string, unknown>>, callOpts?: DomainCallOptions): Promise<boolean> {
    return this.#posts.setPostsPrivacy(postIds, privacyInput, callOpts);
  }
  public deleteAllAccountPosts(options?: { readonly maxPages?: number; readonly maxItems?: number }, callOpts?: DomainCallOptions): Promise<boolean> {
    return this.#posts.deleteAllActivityPosts(options, callOpts);
  }
  public scanMarketInfo(listingId: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#posts.getMarketplaceListingInfo(listingId, callOpts);
  }
  public markMarketListingsSeen(listingIds: readonly string[], callOpts?: DomainCallOptions): Promise<MarketplaceSeenResult[]> {
    return this.#posts.markMarketplaceListingsSeen(listingIds, callOpts);
  }
  public setMarketLocation(latitude: number, longitude: number, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return this.#posts.setMarketplaceLocation(latitude, longitude, callOpts);
  }
  public scanLocationSuggestions(query: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
    return this.#posts.searchLocationSuggestions(query, callOpts);
  }
  public searchTagSuggestion(keyword: string, profileId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
    return this.#posts.searchTagSuggestions(keyword, profileId, callOpts);
  }
  public getComposerPresets(callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#posts.getComposerPresets(callOpts);
  }
  public getLinkPreview(url: string, callOpts?: DomainCallOptions): Promise<unknown> {
    return this.#posts.getLinkPreview(url, callOpts);
  }
  public getHighlightGroupInfo(postId: string, groupId: string, callOpts?: DomainCallOptions): Promise<ComposerSuggestionItem[]> {
    return this.#posts.getGroupHighlightMentions(postId, groupId, callOpts);
  }
  public setLocale(locale: string, callOpts?: DomainCallOptions): Promise<ExecutionResult<unknown>> {
    return this.#posts.setLocale(locale, callOpts);
  }
}

/** Familiar comment creation, listing, and livestream pinning API wrapper over `CommentsDomain`. */
export class CommentApi {
  readonly #comments: CommentsDomain;
  public constructor(comments: CommentsDomain) { this.#comments = comments; }

  public scanComments(input: ListCommentsInput, options?: DomainCallOptions): Promise<ListCommentsResult> {
    return this.#comments.list(input, options);
  }
  public commentPost(input: CreateCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return this.#comments.create(input, options);
  }
  public replyComment(input: ReplyCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return this.#comments.reply(input, options);
  }
  public commentPostAnonymous(input: CreateAnonymousCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return this.#comments.createAnonymous(input, options);
  }
  public commentLivestream(input: CommentLivestreamInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return this.#comments.commentLivestream(input, options);
  }
  public pinCommentLivestream(input: PinLivestreamCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return this.#comments.pinLivestreamComment(input, options);
  }
  public commentVideo(input: PublishVideoCommentInput, options?: DomainCallOptions): Promise<CommentWriteResult> {
    return this.#comments.publishVideoComment(input, options);
  }
}
