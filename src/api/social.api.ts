import type { DomainCallOptions } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
import type {
  AcceptFriendRequestOptions,
  BirthdayWishResult,
  FriendBirthdayEntry,
  FriendEntry,
  FriendMutationResult,
  FriendRequestEntry,
  FriendsDomain,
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
import type {
  InteractionsDomain,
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
import type { PostsDomain, PublishPostResult, PublishStoryInput } from '../domains/posts/index.js';

/** Familiar reaction API wrapper over `InteractionsDomain`. */
export class ReactionApi {
  readonly #interactions: InteractionsDomain;
  public constructor(interactions: InteractionsDomain) { this.#interactions = interactions; }

  public reactPost(input: ReactPostInput, options?: DomainCallOptions): Promise<ReactionResult> {
    return this.#interactions.reactToPost(input, options);
  }
  public reactComment(input: ReactCommentInput, options?: DomainCallOptions): Promise<ReactionResult> {
    return this.#interactions.reactToComment(input, options);
  }
  public reactReel(input: ReactReelInput, options?: DomainCallOptions): Promise<ReactionResult> {
    return this.#interactions.reactToReel(input, options);
  }
  public scanReactions(input: ListReactionsInput, options?: DomainCallOptions): Promise<ListReactionsResult> {
    return this.#interactions.listReactions(input, options);
  }
}

/** Familiar share and link-preview API wrapper over `InteractionsDomain`. */
export class ShareApi {
  readonly #interactions: InteractionsDomain;
  public constructor(interactions: InteractionsDomain) { this.#interactions = interactions; }

  public shareWall(input: ShareWallInput, options?: DomainCallOptions): Promise<ShareResult> {
    return this.#interactions.shareToWall(input, options);
  }
  public shareGroup(input: ShareGroupInput, options?: DomainCallOptions): Promise<ShareResult> {
    return this.#interactions.shareToGroup(input, options);
  }
  public shareStory(input: ShareStoryInput, options?: DomainCallOptions): Promise<ShareResult> {
    return this.#interactions.shareToStory(input, options);
  }
  public scanShares(input: ListResharesInput, options?: DomainCallOptions): Promise<ListResharesResult> {
    return this.#interactions.listReshares(input, options);
  }
  public scrapeShareLink(linkUrl: string, options?: DomainCallOptions): Promise<string | undefined> {
    return this.#interactions.scrapeShareLink(linkUrl, options);
  }
}

/** Familiar story publishing and interaction API wrapper over `InteractionsDomain` and `PostsDomain`. */
export class StoryApi {
  readonly #interactions: InteractionsDomain;
  readonly #posts: PostsDomain;
  public constructor(interactions: InteractionsDomain, posts: PostsDomain) {
    this.#interactions = interactions;
    this.#posts = posts;
  }

  public postStory(input: PublishStoryInput, callOpts?: DomainCallOptions): Promise<PublishPostResult> {
    return this.#posts.publishStory(input, callOpts);
  }
  public replyStory(input: ReplyStoryInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return this.#interactions.replyToStory(input, options);
  }
  public reactStory(input: ReactStoryInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return this.#interactions.reactToStory(input, options);
  }
  public increaseStoryView(input: MarkStorySeenInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return this.#interactions.markStorySeen(input, options);
  }
  public updateStoryPrivacy(input: UpdateStoryPrivacyInput, options?: DomainCallOptions): Promise<StoryActionResult> {
    return this.#interactions.updateStoryPrivacy(input, options);
  }
}

/** Familiar friend graph and birthday wish API wrapper over `FriendsDomain`. */
export class FriendApi {
  readonly #friends: FriendsDomain;
  public constructor(friends: FriendsDomain) { this.#friends = friends; }

  public scanFriends(options?: ListFriendsOptions): Promise<PaginateCursorResult<FriendEntry>> {
    return this.#friends.listFriends(options);
  }
  public scanFriendsByName(query: string, options?: SearchFriendsOptions): Promise<PaginateCursorResult<FriendEntry>> {
    return this.#friends.searchFriendsByName(query, options);
  }
  public scanPendingRequests(options?: FriendsPaginationOptions): Promise<PaginateCursorResult<FriendRequestEntry>> {
    return this.#friends.listPendingRequests(options);
  }
  public scanFriendSuggestions(options?: FriendSuggestionsOptions): Promise<PaginateCursorResult<FriendSuggestionEntry>> {
    return this.#friends.listSuggestions(options);
  }
  public scanBirthdaysToday(options?: ListBirthdaysOptions): Promise<FriendBirthdayEntry[]> {
    return this.#friends.listBirthdaysToday(options);
  }
  public addFriend(targetUserId: string, options?: SendFriendRequestOptions): Promise<FriendMutationResult> {
    return this.#friends.sendRequest(targetUserId, options);
  }
  public acceptFriendRequest(requesterId: string, options?: AcceptFriendRequestOptions): Promise<FriendMutationResult> {
    return this.#friends.acceptRequest(requesterId, options);
  }
  public unfriend(targetUserId: string, options?: UnfriendOptions): Promise<FriendMutationResult> {
    return this.#friends.unfriend(targetUserId, options);
  }
  public unfollowFriend(targetUserId: string, options?: FriendUnfollowOptions): Promise<FriendMutationResult> {
    return this.#friends.unfollow(targetUserId, options);
  }
  public sendBirthdayWish(input: PostBirthdayWishInput, options?: DomainCallOptions): Promise<BirthdayWishResult> {
    return this.#friends.postBirthdayWish(input, options);
  }
}
