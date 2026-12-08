import type { DomainCallOptions, DomainContext } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
import * as friendsFn from '../domains/friends/index.js';
import type {
  AcceptFriendRequestOptions,
  BirthdayWishResult,
  FriendBirthdayEntry,
  FriendEntry,
  FriendMutationResult,
  FriendRequestEntry,
  FriendsPaginationOptions,
  FriendSuggestionEntry,
  FriendSuggestionsOptions,
  FriendUnfollowOptions,
  ListBirthdaysOptions,
  ListFriendsOptions,
  PostBirthdayWishInput,
  SearchFriendsOptions,
  SendFriendRequestOptions,
  UnfriendOptions,
} from '../domains/friends/index.js';
import * as interactionsFn from '../domains/interactions/index.js';
import type {
  ListReactionsInput,
  ListReactionsResult,
  ListResharesInput,
  ListResharesResult,
  MarkStorySeenInput,
  ReactCommentInput,
  ReactionResult,
  ReactPostInput,
  ReactReelInput,
  ReactStoryInput,
  ReplyStoryInput,
  ShareGroupInput,
  ShareResult,
  ShareStoryInput,
  ShareWallInput,
  StoryActionResult,
  UpdateStoryPrivacyInput,
} from '../domains/interactions/index.js';
import * as postsFn from '../domains/posts/index.js';
import type { PublishPostResult, PublishStoryInput } from '../domains/posts/index.js';

/** Reaction API bound directly to `DomainContext`. */
export class ReactionApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public reactPost(input: ReactPostInput, options?: DomainCallOptions): Promise<ReactionResult> {
    return interactionsFn.reactToPost(this.#ctx, input, options);
  }
  public reactComment(input: ReactCommentInput, options?: DomainCallOptions): Promise<ReactionResult> {
    return interactionsFn.reactToComment(this.#ctx, input, options);
  }
  public reactReel(input: ReactReelInput, options?: DomainCallOptions): Promise<ReactionResult> {
    return interactionsFn.reactToReel(this.#ctx, input, options);
  }
  public scanReactions(input: ListReactionsInput, options?: DomainCallOptions): Promise<ListReactionsResult> {
    return interactionsFn.listReactions(this.#ctx, input, options);
  }
}

/** Share and link-preview API bound directly to `DomainContext`. */
export class ShareApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public shareWall(input: ShareWallInput, options?: DomainCallOptions): Promise<ShareResult> {
    return interactionsFn.shareToWall(this.#ctx, input, options);
  }
  public shareGroup(input: ShareGroupInput, options?: DomainCallOptions): Promise<ShareResult> {
    return interactionsFn.shareToGroup(this.#ctx, input, options);
  }
  public shareStory(input: ShareStoryInput, options?: DomainCallOptions): Promise<ShareResult> {
    return interactionsFn.shareToStory(this.#ctx, input, options);
  }
  public scanShares(input: ListResharesInput, options?: DomainCallOptions): Promise<ListResharesResult> {
    return interactionsFn.listReshares(this.#ctx, input, options);
  }
  public scrapeShareLink(linkUrl: string, options?: DomainCallOptions): Promise<string | undefined> {
    return interactionsFn.scrapeShareLink(this.#ctx, linkUrl, options);
  }
}

/** Story publishing and interaction API bound directly to `DomainContext`. */
export class StoryApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public postStory(input: PublishStoryInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return postsFn.publishStory(this.#ctx, input, callOpts);
  }
  public replyStory(input: ReplyStoryInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return interactionsFn.replyToStory(this.#ctx, input, options);
  }
  public reactStory(input: ReactStoryInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return interactionsFn.reactToStory(this.#ctx, input, options);
  }
  public increaseStoryView(input: MarkStorySeenInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return interactionsFn.markStorySeen(this.#ctx, input, options);
  }
  /** Updates story privacy via `interactions.changeStoryPrivacy`, returning `StoryActionResult` (see `PostApi.updateStoryPrivacy` for `posts.setStoryAudienceMode`). */
  public updateStoryPrivacy(input: UpdateStoryPrivacyInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return interactionsFn.updateStoryPrivacy(this.#ctx, input, options);
  }
}

/** Friend graph and birthday wish API bound directly to `DomainContext`. */
export class FriendApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public scanFriends(options?: ListFriendsOptions): Promise<PaginateCursorResult<FriendEntry>> {
    return friendsFn.listFriends(this.#ctx, options);
  }
  public scanFriendsByName(query: string, options?: SearchFriendsOptions): Promise<PaginateCursorResult<FriendEntry>> {
    return friendsFn.searchFriendsByName(this.#ctx, query, options);
  }
  public scanPendingRequests(options?: FriendsPaginationOptions): Promise<PaginateCursorResult<FriendRequestEntry>> {
    return friendsFn.listPendingRequests(this.#ctx, options);
  }
  public scanFriendSuggestions(options?: FriendSuggestionsOptions): Promise<PaginateCursorResult<FriendSuggestionEntry>> {
    return friendsFn.listSuggestions(this.#ctx, options);
  }
  public scanBirthdaysToday(options?: ListBirthdaysOptions): Promise<FriendBirthdayEntry[]> {
    return friendsFn.listBirthdaysToday(this.#ctx, options);
  }
  public addFriend(targetUserId: string, options?: SendFriendRequestOptions): Promise<FriendMutationResult> {
    return friendsFn.sendRequest(this.#ctx, targetUserId, options);
  }
  public acceptFriendRequest(requesterId: string, options?: AcceptFriendRequestOptions): Promise<FriendMutationResult> {
    return friendsFn.acceptRequest(this.#ctx, requesterId, options);
  }
  public unfriend(targetUserId: string, options?: UnfriendOptions): Promise<FriendMutationResult> {
    return friendsFn.unfriend(this.#ctx, targetUserId, options);
  }
  public unfollowFriend(targetUserId: string, options?: FriendUnfollowOptions): Promise<FriendMutationResult> {
    return friendsFn.unfollow(this.#ctx, targetUserId, options);
  }
  public sendBirthdayWish(input: PostBirthdayWishInput, options?: DomainCallOptions): Promise<BirthdayWishResult> {
    return friendsFn.postBirthdayWish(this.#ctx, input, options);
  }
}
