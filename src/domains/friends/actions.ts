import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type DomainCallOptions,
  type DomainContext,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  toExecuteOptions,
} from '../_shared/context.js';
import { createClientMutationId, spinText } from '../_shared/text.js';
import { resolveFriendsActorId } from './list.js';
import type {
  AcceptFriendRequestOptions,
  BirthdayWishResult,
  FriendMutationResult,
  FriendUnfollowOptions,
  PostBirthdayWishInput,
  SendFriendRequestOptions,
  UnfriendOptions,
} from './types.js';

function readTargetConfirmation(
  candidate: unknown,
  expectedId: string,
  statusKey = 'friendship_status',
): { readonly confirmed: boolean; readonly friendshipStatus?: string } {
  if (!isRecord(candidate)) return { confirmed: false };
  const candidateId = readString(candidate, 'id');
  if (candidateId !== undefined && candidateId !== expectedId) return { confirmed: false };
  const status = readString(candidate, statusKey);
  if (candidateId === undefined && status === undefined) return { confirmed: false };
  return { confirmed: true, ...(status !== undefined ? { friendshipStatus: status } : {}) };
}

/** Sends a friend request to `targetUserId` via a single clean GraphQL mutation path. */
export async function sendRequest(
  ctx: DomainContext,
  targetUserId: string,
  options?: SendFriendRequestOptions,
): Promise<FriendMutationResult> {
  const cleanTargetId = requirePositiveId(targetUserId, 'targetUserId');
  const actorId = resolveFriendsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'friends.sendRequest',
    {
      input: {
        click_correlation_id: String(Date.now()),
        click_proof_validation_result: '{"validated":true}',
        friend_requestee_ids: [cleanTargetId],
        friending_channel: options?.friendingChannel ?? 'PROFILE_BUTTON',
        people_you_may_know_location: 'none',
        refs: [null],
        warn_ack_for_ids: options?.acknowledgeWarning === false ? [] : [cleanTargetId],
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      scale: 1,
    },
    toExecuteOptions(options),
  );

  const requestees = readPath(res.raw.mergedData, ['friend_request_send.friend_requestees']);
  const firstRequestee = Array.isArray(requestees) ? requestees[0] : undefined;
  const confirmation = readTargetConfirmation(firstRequestee, cleanTargetId);
  return {
    succeeded: confirmation.confirmed,
    targetUserId: cleanTargetId,
    ...(confirmation.friendshipStatus !== undefined
      ? { friendshipStatus: confirmation.friendshipStatus }
      : {}),
    raw: res.raw.mergedData,
  };
}

/** Accepts an incoming pending friend request from `requesterId`. */
export async function acceptRequest(
  ctx: DomainContext,
  requesterId: string,
  options?: AcceptFriendRequestOptions,
): Promise<FriendMutationResult> {
  const cleanRequesterId = requirePositiveId(requesterId, 'requesterId');
  const actorId = resolveFriendsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'friends.acceptRequest',
    {
      input: {
        click_proof_validation_result: '{"validated":true}',
        friend_requester_id: cleanRequesterId,
        friending_channel: options?.friendingChannel ?? 'FRIENDS_HOME_REQUESTS',
        warn_ack: false,
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      scale: 1,
      refresh_num: 0,
      should_fix_banner: false,
    },
    toExecuteOptions(options),
  );

  const requester = readPath(res.raw.mergedData, ['friend_request_accept.friend_requester']);
  const confirmation = readTargetConfirmation(requester, cleanRequesterId);
  return {
    succeeded: confirmation.confirmed,
    targetUserId: cleanRequesterId,
    ...(confirmation.friendshipStatus !== undefined
      ? { friendshipStatus: confirmation.friendshipStatus }
      : {}),
    raw: res.raw.mergedData,
  };
}

/** Removes `targetUserId` from the active user's friend list. */
export async function unfriend(
  ctx: DomainContext,
  targetUserId: string,
  options?: UnfriendOptions,
): Promise<FriendMutationResult> {
  const cleanTargetId = requirePositiveId(targetUserId, 'targetUserId');
  const actorId = resolveFriendsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'friends.unfriend',
    {
      input: {
        source: options?.source ?? 'bd_profile_button',
        unfriended_user_id: cleanTargetId,
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      scale: 1,
    },
    toExecuteOptions(options),
  );

  const entity = readPath(res.raw.mergedData, [
    'friend_remove.unfriended_person',
    'unfriend.unfriended_user',
    'unfriend.former_friend',
  ]);
  const confirmation = readTargetConfirmation(entity, cleanTargetId);
  return {
    succeeded: confirmation.confirmed,
    targetUserId: cleanTargetId,
    ...(confirmation.friendshipStatus !== undefined
      ? { friendshipStatus: confirmation.friendshipStatus }
      : {}),
    raw: res.raw.mergedData,
  };
}

/** Unfollows `targetUserId` without removing the friendship connection. */
export async function unfollow(
  ctx: DomainContext,
  targetUserId: string,
  options?: FriendUnfollowOptions,
): Promise<FriendMutationResult> {
  const cleanTargetId = requirePositiveId(targetUserId, 'targetUserId');
  const actorId = resolveFriendsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'friends.unfollow',
    {
      action_render_location: options?.actionRenderLocation ?? 'FRIEND_MENU',
      input: {
        is_tracking_encrypted: false,
        subscribe_location: options?.subscribeLocation ?? 'PROFILE',
        tracking: null,
        unsubscribee_id: cleanTargetId,
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
      scale: 1,
    },
    toExecuteOptions(options),
  );

  const unsubscribee = readPath(res.raw.mergedData, ['actor_unsubscribe.unsubscribee']);
  const confirmation = readTargetConfirmation(unsubscribee, cleanTargetId, 'subscribe_status');
  return {
    succeeded: confirmation.confirmed,
    targetUserId: cleanTargetId,
    ...(confirmation.friendshipStatus !== undefined
      ? { friendshipStatus: confirmation.friendshipStatus }
      : {}),
    raw: res.raw.mergedData,
  };
}

/** Posts a birthday wish on `input.targetUserId`'s timeline with optional spintax rendering. */
export async function postBirthdayWish(
  ctx: DomainContext,
  input: PostBirthdayWishInput,
  options?: DomainCallOptions,
): Promise<BirthdayWishResult> {
  const cleanTargetId = requirePositiveId(input.targetUserId, 'targetUserId');
  const rawMessage = requireNonEmpty(input.message, 'message');
  const actorId = resolveFriendsActorId(ctx, options);
  const rendered =
    input.spin !== undefined && input.spin !== false
      ? spinText(rawMessage, input.spin === true ? undefined : input.spin)
      : rawMessage;
  const cleanMessage = requireNonEmpty(rendered, 'message');

  const res = await ctx.executor.execute<unknown>(
    'friends.postBirthdayWish',
    {
      input: {
        audience: { to_id: cleanTargetId },
        composer_entry_point: 'birthday_reminder_list',
        composer_source_surface: 'event',
        source: 'WEB',
        message: { ranges: [], text: cleanMessage },
        tracking: [null],
        actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(options),
  );

  const story = readPath(res.raw.mergedData, ['story_create.story']);
  const storyId = isRecord(story) ? (readString(story, 'id') ?? readString(story, 'post_id')) : undefined;
  return {
    succeeded: isRecord(story),
    targetUserId: cleanTargetId,
    ...(storyId !== undefined ? { storyId } : {}),
    message: cleanMessage,
    raw: res.raw.mergedData,
  };
}
