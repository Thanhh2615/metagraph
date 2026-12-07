import { MetaGraphError } from '../../core/protocol/errors.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import {
  type DomainCallOptions, type DomainContext, extractConnection,
  readPath, requireNonEmpty, requirePositiveId, toExecuteOptions,
} from '../_shared/context.js';
import { encodeApprovalTargetId } from '../_shared/feedback.js';
import { paginateCursor, type PaginateCursorResult } from '../_shared/pagination.js';
import { createClientMutationId } from '../_shared/text.js';
import { makeGroupPaginationArgs, resolveGroupsActorId } from './info.js';
import type {
  ApprovePostByAuthorInput, GroupMutationOutcome, GroupPendingPostEntry,
  GroupRoleKind, ListPendingGroupPostsOptions, PendingPostTarget,
} from './types.js';

function mapPendingPostEntry(raw: unknown): GroupPendingPostEntry | undefined {
  if (!isRecord(raw)) return undefined;
  const postId = readString(raw, 'post_id')?.trim();
  const id = readString(raw, 'id')?.trim() ?? postId;
  if (!id) return undefined;
  const firstActor = Array.isArray(raw['actors']) ? raw['actors'][0] : undefined;
  const authorId = isRecord(firstActor) ? readString(firstActor, 'id') : undefined;
  return {
    id,
    ...(postId !== undefined && postId.length > 0 ? { postId } : {}),
    ...(authorId !== undefined ? { authorId } : {}),
    raw,
  };
}

/** Lists pending group posts or searches pending posts filtered by optional `authorId`. */
export function listPendingGroupPosts(
  ctx: DomainContext,
  groupId: string,
  options?: ListPendingGroupPostsOptions,
): Promise<PaginateCursorResult<GroupPendingPostEntry>> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const cleanAuthorId = options?.authorId !== undefined ? requirePositiveId(options.authorId, 'authorId') : undefined;

  if (cleanAuthorId !== undefined) {
    return paginateCursor(
      makeGroupPaginationArgs({ ...options, maxPages: 1 }, (item) => item.id, async () => {
        const res = await ctx.executor.execute<unknown>(
          'groups.searchPendingPosts',
          {
            afterTime: 0, authorID: cleanAuthorId, beforeTime: 0, groupID: cleanGroupId, linkType: null, orderBy: null,
            postType: null, search: '', source: null, subgroupIDs: null, feedbackSource: 0, feedLocation: 'GROUP_PENDING',
            privacySelectorRenderLocation: 'STREAM', renderLocation: 'group_pending_queue', scale: 1,
          },
          toExecuteOptions(options),
        );
        return extractConnection({ data: res.raw.mergedData }, ['data.group.pending_posts_search'], mapPendingPostEntry);
      }),
    );
  }

  return paginateCursor(
    makeGroupPaginationArgs(options, (item) => item.id, async (cursor) => {
      const res = await ctx.executor.execute<unknown>(
        'groups.listPendingPosts',
        {
          count: options?.count ?? 3, cursor: cursor ?? null, feedLocation: 'GROUP_PENDING', feedbackSource: 0,
          focusCommentID: null, hoistedPostID: null, pendingStoriesOrderBy: null, privacySelectorRenderLocation: 'STREAM',
          referringStoryRenderLocation: null, renderLocation: 'group_pending_queue', scale: 1, useDefaultActor: false, id: cleanGroupId,
        },
        toExecuteOptions(options),
      );
      return extractConnection({ data: res.raw.mergedData }, ['data.node.pending_posts_section_stories'], mapPendingPostEntry);
    }),
  );
}

function resolvePendingStoryTokens(targets: readonly PendingPostTarget[]): string[] {
  if (targets.length === 0) {
    throw new MetaGraphError({ category: 'validation', message: 'At least one pending post target is required' });
  }
  return targets.map((target) => {
    if (typeof target === 'string') return requireNonEmpty(target, 'storyId');
    return encodeApprovalTargetId(
      requirePositiveId(target.authorId, 'authorId'),
      requirePositiveId(target.postId, 'postId'),
    );
  });
}

async function runPendingPostsBulkAction(
  ctx: DomainContext,
  groupId: string,
  targets: readonly PendingPostTarget[],
  actionType: 'APPROVE' | 'DECLINE',
  options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const storyIds = resolvePendingStoryTokens(targets);
  const actorId = resolveGroupsActorId(ctx, options);
  const opKey = actionType === 'APPROVE' ? 'groups.bulkApprovePendingPosts' : 'groups.bulkDeclinePendingPosts';

  const baseInput: Record<string, unknown> = {
    actor_id: actorId, client_mutation_id: createClientMutationId(), group_id: cleanGroupId,
    story_ids: storyIds, bulk_action_type: actionType, pending_post_filters: {}, source: 'group_pending_posts',
    story_ids_to_preapprove: actionType === 'APPROVE' ? [] : null,
    ...(actionType === 'APPROVE' ? { attribution_id_v2: null } : {}),
  };

  const vars: Record<string, unknown> = {
    currentSection: 'PENDING_POSTS', input: baseInput, scale: 1,
    ...(actionType === 'APPROVE'
      ? {
          feedLocation: 'GROUP', feedbackSource: 0, focusCommentID: null, hoistStories: [], hoistStoriesCount: 0,
          hasHoistStories: false, sortingSetting: null, useDefaultActor: false, privacySelectorRenderLocation: 'STREAM',
          referringStoryRenderLocation: null, renderLocation: 'group', shouldDeferMainFeed: false,
        }
      : {}),
  };

  const res = await ctx.executor.execute<unknown>(opKey, vars, toExecuteOptions(options));
  const groupObj = readPath(res.raw.mergedData, ['group_bulk_action_pending_post.group']);
  return { succeeded: isRecord(groupObj), groupId: cleanGroupId, targetIds: storyIds, raw: res.raw.mergedData };
}

/** Bulk-approves pending group posts identified by encoded tokens or `{ postId, authorId }` pairs. */
export function approvePendingPosts(
  ctx: DomainContext, groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  return runPendingPostsBulkAction(ctx, groupId, targets, 'APPROVE', options);
}

/** Approves a single pending group post identified by encoded token or `{ postId, authorId }`. */
export function approvePendingPost(
  ctx: DomainContext, groupId: string, target: PendingPostTarget, options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  return runPendingPostsBulkAction(ctx, groupId, [target], 'APPROVE', options);
}

/** Bulk-declines pending group posts identified by encoded tokens or `{ postId, authorId }` pairs. */
export function declinePendingPosts(
  ctx: DomainContext, groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  return runPendingPostsBulkAction(ctx, groupId, targets, 'DECLINE', options);
}

/** Approves a single pending post by encoding `(authorId, postId)` via `encodeApprovalTargetId`. */
export async function approvePostByAuthor(
  ctx: DomainContext,
  input: ApprovePostByAuthorInput,
  options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = requirePositiveId(input.groupId, 'groupId');
  const cleanPostId = requirePositiveId(input.postId, 'postId');
  const cleanAuthorId = requirePositiveId(input.authorId, 'authorId');
  const actorId = resolveGroupsActorId(ctx, options);
  const storyId = encodeApprovalTargetId(cleanAuthorId, cleanPostId);

  const res = await ctx.executor.execute<unknown>(
    'groups.approvePostByAuthor',
    {
      currentSection: 'PENDING_POSTS',
      input: {
        action_source: 'GROUP_PENDING_POSTS', attribution_id_v2: null, group_id: cleanGroupId, story_id: storyId,
        trust_author: input.trustAuthor ?? false, actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      feedLocation: 'GROUP', feedbackSource: 0, focusCommentID: null, hoistStories: [], hoistStoriesCount: 0,
      hasHoistStories: false, scale: 1, sortingSetting: null, useDefaultActor: false,
      privacySelectorRenderLocation: 'STREAM', referringStoryRenderLocation: null, renderLocation: 'group',
      shouldDeferMainFeed: false, memberID: cleanAuthorId, groupID: cleanGroupId,
    },
    toExecuteOptions(options),
  );
  const payload = readPath(res.raw.mergedData, ['group_approve_pending_post.group', 'group_approve_pending_post']);
  return { succeeded: isRecord(payload), groupId: cleanGroupId, targetIds: [storyId], raw: res.raw.mergedData };
}

/** Approves a pending member request and their pending content in `groupId`. */
export async function approveParticipant(
  ctx: DomainContext, groupId: string, userId: string, options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const cleanUserId = requirePositiveId(userId, 'userId');
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.approveParticipant',
    { input: { action: 'APPROVE_PARTICIPANT_AND_CONTENT', group_id: cleanGroupId, user_id: cleanUserId, actor_id: actorId, client_mutation_id: createClientMutationId() } },
    toExecuteOptions(options),
  );
  const groupObj = readPath(res.raw.mergedData, ['forum_moderate_pending_member_request.group', 'forum_moderate_pending_member_request']);
  return { succeeded: isRecord(groupObj), groupId: cleanGroupId, targetIds: [cleanUserId], raw: res.raw.mergedData };
}

/** Declines a pending member request in `groupId`. */
export async function declinePendingMember(
  ctx: DomainContext, groupId: string, userId: string, options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const cleanUserId = requirePositiveId(userId, 'userId');
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.declinePendingMember',
    {
      currentSection: 'MEMBER_REQUESTS', scale: 1,
      input: {
        attribution_id_v2: null, consequence: 'NONE', group_id: cleanGroupId, name_search_string: '',
        pending_member_filters: { filters: [] }, source: 'requests_queue', user_id: cleanUserId,
        actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(options),
  );
  const groupObj = readPath(res.raw.mergedData, ['group_decline_pending_member.group', 'group_decline_pending_member']);
  return { succeeded: isRecord(groupObj), groupId: cleanGroupId, targetIds: [cleanUserId], raw: res.raw.mergedData };
}

/** Bulk-approves all pending member requests matching optional `searchQuery` in `groupId`. */
export async function approveAllPendingMembers(
  ctx: DomainContext, groupId: string, searchQuery = '', options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.approveAllPendingMembers',
    {
      input: {
        attribution_id_v2: null, group_id: cleanGroupId, name_search_string: searchQuery.trim(),
        pending_member_filters: { filters: [] }, source: 'requests_queue', actor_id: actorId,
        client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(options),
  );
  const groupObj = readPath(res.raw.mergedData, ['group_approve_all_pending_members.group']);
  return { succeeded: isRecord(groupObj), groupId: cleanGroupId, raw: res.raw.mergedData };
}

async function inviteGroupRole(
  ctx: DomainContext, groupId: string, memberId: string, role: GroupRoleKind, options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const cleanMemberId = requirePositiveId(memberId, 'memberId');
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.inviteRole',
    {
      groupID: cleanGroupId, memberID: cleanMemberId, scale: 1, isContextualProfile: false,
      input: {
        action_source: 'ROLE_PLATFORM_MANAGE_ROLES', admin_type: role.toLowerCase(), group_id: cleanGroupId,
        user_id: cleanMemberId, actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
    },
    toExecuteOptions(options),
  );
  const groupObj = readPath(res.raw.mergedData, ['group_add_admin.group']);
  return { succeeded: isRecord(groupObj), groupId: cleanGroupId, targetIds: [cleanMemberId], raw: res.raw.mergedData };
}

/** Invites `memberId` to become an admin of `groupId`. */
export function inviteGroupAdmin(ctx: DomainContext, groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
  return inviteGroupRole(ctx, groupId, memberId, 'ADMIN', options);
}

/** Invites `memberId` to become a moderator of `groupId`. */
export function inviteGroupModerator(ctx: DomainContext, groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
  return inviteGroupRole(ctx, groupId, memberId, 'MODERATOR', options);
}

/** Accepts an admin or moderator role invitation for `groupId`. */
export async function acceptGroupRoleInvite(
  ctx: DomainContext, groupId: string, role: GroupRoleKind = 'ADMIN', options?: DomainCallOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = requirePositiveId(groupId, 'groupId');
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.acceptRoleInvite',
    {
      input: {
        admin_type: role, group_id: cleanGroupId, source: 'GROUP_PAGE',
        actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      inviteShortLinkKey: null, scale: 1,
    },
    toExecuteOptions(options),
  );
  const groupObj = readPath(res.raw.mergedData, ['group_accept_admin_invite.group']);
  return { succeeded: isRecord(groupObj), groupId: cleanGroupId, state: role, raw: res.raw.mergedData };
}
