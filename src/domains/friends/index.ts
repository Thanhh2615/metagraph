import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import type { PaginateCursorResult } from '../_shared/pagination.js';
import { acceptRequest, postBirthdayWish, sendRequest, unfollow, unfriend } from './actions.js';
import {
  listBirthdaysToday,
  listFriends,
  listPendingRequests,
  listSuggestions,
  searchFriendsByName,
} from './list.js';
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
} from './types.js';

export type {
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
} from './types.js';
export {
  listFriends,
  searchFriendsByName,
  listPendingRequests,
  listSuggestions,
  listBirthdaysToday,
} from './list.js';
export {
  sendRequest,
  acceptRequest,
  unfriend,
  unfollow,
  postBirthdayWish,
} from './actions.js';

/** Bound friends domain facade exposed on `MetaGraphClient.domains.friends`. */
export interface FriendsDomain {
  listFriends(options?: ListFriendsOptions): Promise<PaginateCursorResult<FriendEntry>>;
  searchFriendsByName(query: string, options?: SearchFriendsOptions): Promise<PaginateCursorResult<FriendEntry>>;
  listPendingRequests(options?: FriendsPaginationOptions): Promise<PaginateCursorResult<FriendRequestEntry>>;
  listSuggestions(options?: FriendSuggestionsOptions): Promise<PaginateCursorResult<FriendSuggestionEntry>>;
  listBirthdaysToday(options?: ListBirthdaysOptions): Promise<FriendBirthdayEntry[]>;
  sendRequest(targetUserId: string, options?: SendFriendRequestOptions): Promise<FriendMutationResult>;
  acceptRequest(requesterId: string, options?: AcceptFriendRequestOptions): Promise<FriendMutationResult>;
  unfriend(targetUserId: string, options?: UnfriendOptions): Promise<FriendMutationResult>;
  unfollow(targetUserId: string, options?: FriendUnfollowOptions): Promise<FriendMutationResult>;
  postBirthdayWish(input: PostBirthdayWishInput, options?: DomainCallOptions): Promise<BirthdayWishResult>;
}

/** Creates a `DomainContext`-bound `FriendsDomain` instance. */
export function createFriendsDomain(ctx: DomainContext): FriendsDomain {
  return {
    listFriends: (options) => listFriends(ctx, options),
    searchFriendsByName: (query, options) => searchFriendsByName(ctx, query, options),
    listPendingRequests: (options) => listPendingRequests(ctx, options),
    listSuggestions: (options) => listSuggestions(ctx, options),
    listBirthdaysToday: (options) => listBirthdaysToday(ctx, options),
    sendRequest: (targetUserId, options) => sendRequest(ctx, targetUserId, options),
    acceptRequest: (requesterId, options) => acceptRequest(ctx, requesterId, options),
    unfriend: (targetUserId, options) => unfriend(ctx, targetUserId, options),
    unfollow: (targetUserId, options) => unfollow(ctx, targetUserId, options),
    postBirthdayWish: (input, options) => postBirthdayWish(ctx, input, options),
  };
}
