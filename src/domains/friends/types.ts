import type { DomainCallOptions } from '../_shared/context.js';
import type { SpinTextOptions } from '../_shared/text.js';

/** Shared cursor-pagination options for friend queries. */
export interface FriendsPaginationOptions extends DomainCallOptions {
  readonly cursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
}

/** Options for `listFriends`. */
export interface ListFriendsOptions extends FriendsPaginationOptions {
  readonly targetUserId?: string;
  readonly pageSize?: number;
}

/** Options for `searchFriendsByName`. */
export interface SearchFriendsOptions extends FriendsPaginationOptions {
  readonly filters?: readonly string[];
  readonly count?: number;
}

/** Options for `listSuggestions`. */
export interface FriendSuggestionsOptions extends FriendsPaginationOptions {
  readonly location?: string;
  readonly count?: number;
}

/** Options for `listBirthdaysToday`. */
export interface ListBirthdaysOptions extends DomainCallOptions {
  readonly offsetMonth?: number;
  readonly streamBirthdayMonths?: boolean;
}

/** Normalized user entry returned by friend directory and search queries. */
export interface FriendEntry {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly avatarUrl?: string;
  readonly raw: unknown;
}

/** Pending incoming friend request summary. */
export interface FriendRequestEntry {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly friendshipStatus?: string;
  readonly socialContext?: string;
  readonly raw: unknown;
}

/** Suggested friend candidate entry. */
export interface FriendSuggestionEntry {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly socialContext?: string;
  readonly raw: unknown;
}

/** Friend with an upcoming or current-day birthday. */
export interface FriendBirthdayEntry {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly birthdayText?: string;
  readonly raw: unknown;
}

/** Options for `sendRequest`. */
export interface SendFriendRequestOptions extends DomainCallOptions {
  readonly friendingChannel?: string;
  readonly acknowledgeWarning?: boolean;
}

/** Options for `acceptRequest`. */
export interface AcceptFriendRequestOptions extends DomainCallOptions {
  readonly friendingChannel?: string;
}

/** Options for `unfriend`. */
export interface UnfriendOptions extends DomainCallOptions {
  readonly source?: string;
}

/** Options for `unfollow`. */
export interface FriendUnfollowOptions extends DomainCallOptions {
  readonly subscribeLocation?: string;
  readonly actionRenderLocation?: string;
}

/** Input payload for `postBirthdayWish`. */
export interface PostBirthdayWishInput {
  readonly targetUserId: string;
  readonly message: string;
  readonly spin?: boolean | SpinTextOptions;
}

/** Standardized outcome returned by friend graph mutations. */
export interface FriendMutationResult {
  readonly succeeded: boolean;
  readonly targetUserId: string;
  readonly friendshipStatus?: string;
  readonly raw: unknown;
}

/** Result returned by `postBirthdayWish`. */
export interface BirthdayWishResult {
  readonly succeeded: boolean;
  readonly targetUserId: string;
  readonly storyId?: string;
  readonly message: string;
  readonly raw: unknown;
}
