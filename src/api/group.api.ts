import type { DomainCallOptions, DomainContext } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
import * as groupsFn from '../domains/groups/index.js';
import type {
  AnswerGroupQuestionsOptions,
  ApprovePostByAuthorInput,
  CreateGroupInput,
  CreateGroupResult,
  CrossGroupFeedItem,
  GroupDetailInfo,
  GroupDiscussionContext,
  GroupFeedPageResult,
  GroupInfoMode,
  GroupMemberEntry,
  GroupMembershipQuestionsResult,
  GroupMutationOutcome,
  GroupPendingJoinEntry,
  GroupPendingPostEntry,
  GroupQuestionAnswerInput,
  GroupRoleKind,
  GroupSearchResult,
  GroupSettingsUpdateOutcome,
  GroupsPaginationOptions,
  GroupSuggestionEntry,
  GroupSummary,
  InviteGroupMembersOptions,
  JoinGroupOptions,
  JoinGroupResult,
  ListGroupFeedOptions,
  ListGroupMembersOptions,
  ListPendingGroupPostsOptions,
  ListProfileGroupsOptions,
  PendingPostTarget,
  ScheduleGroupPostInput,
  ScheduleGroupPostResult,
  SearchGroupPostsOptions,
  SearchGroupsByKeywordOptions,
  SearchGroupsByLocationOptions,
  UpdateGroupSettingsInput,
} from '../domains/groups/index.js';

/** Community group membership, feed, and moderation API bound directly to `DomainContext`. */
export class GroupApi {
  readonly #ctx: DomainContext;
  public constructor(ctx: DomainContext) { this.#ctx = ctx; }

  public validateGroupId(identifier: string, fieldName?: string): string {
    return groupsFn.validateGroupIdentifier(identifier, fieldName);
  }
  public normalizeGroupId(raw: string, fieldName?: string): string {
    return groupsFn.normalizeGroupIdentifier(raw, fieldName);
  }
  public parseGroupFeedPage(response: unknown, groupId: string): GroupFeedPageResult {
    return groupsFn.parseGroupFeedPage(response, groupId);
  }
  public getGroupBasicInfo(groupId: string, options?: DomainCallOptions & { readonly currentSection?: string }): Promise<Record<string, unknown>> {
    return groupsFn.getGroupBasicInfo(this.#ctx, groupId, options);
  }
  public getGroupAboutInfo(groupId: string, options?: DomainCallOptions): Promise<Record<string, unknown>> {
    return groupsFn.getGroupAboutInfo(this.#ctx, groupId, options);
  }
  public scanGroupInfo(groupId: string, mode?: GroupInfoMode, options?: DomainCallOptions): Promise<GroupDetailInfo> {
    return groupsFn.getGroupInfo(this.#ctx, groupId, mode, options);
  }
  public getGroupDiscussionContext(groupId: string, options?: DomainCallOptions): Promise<GroupDiscussionContext> {
    return groupsFn.getGroupDiscussionContext(this.#ctx, groupId, options);
  }
  public scanGroupMembers(groupId: string, options?: ListGroupMembersOptions): Promise<PaginateCursorResult<GroupMemberEntry>> {
    return groupsFn.listGroupMembers(this.#ctx, groupId, options);
  }
  public scanJoinedGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>> {
    return groupsFn.listJoinedGroups(this.#ctx, options);
  }
  public scanGroupsByProfile(options: ListProfileGroupsOptions): Promise<PaginateCursorResult<GroupSummary>> {
    return groupsFn.listProfileGroups(this.#ctx, options);
  }
  public scanManagedGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>> {
    return groupsFn.listManagedGroups(this.#ctx, options);
  }
  public scanPendingGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupPendingJoinEntry>> {
    return groupsFn.listPendingGroupJoins(this.#ctx, options);
  }
  public scanGroupsByKeyword(keyword: string, options?: SearchGroupsByKeywordOptions): Promise<PaginateCursorResult<GroupSearchResult>> {
    return groupsFn.searchGroupsByKeyword(this.#ctx, keyword, options);
  }
  public scanGroupsByLocation(keyword: string, options: SearchGroupsByLocationOptions): Promise<PaginateCursorResult<GroupSearchResult>> {
    return groupsFn.searchGroupsByLocation(this.#ctx, keyword, options);
  }
  public scanGroupSuggestions(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSuggestionEntry>> {
    return groupsFn.listGroupSuggestions(this.#ctx, options);
  }
  public joinGroup(groupId: string, options?: JoinGroupOptions): Promise<JoinGroupResult> {
    return groupsFn.joinGroup(this.#ctx, groupId, options);
  }
  public leaveGroup(groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.leaveGroup(this.#ctx, groupId, options);
  }
  public leavePendingGroup(groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.cancelPendingJoin(this.#ctx, groupId, options);
  }
  public scanJoinQuestions(groupId: string, options?: DomainCallOptions): Promise<GroupMembershipQuestionsResult> {
    return groupsFn.getMembershipQuestions(this.#ctx, groupId, options);
  }
  public answerJoinQuestions(groupId: string, answers: readonly GroupQuestionAnswerInput[], options?: AnswerGroupQuestionsOptions): Promise<GroupMutationOutcome> {
    return groupsFn.answerMembershipQuestions(this.#ctx, groupId, answers, options);
  }
  public inviteFriendsToGroup(groupId: string, userIds: readonly string[], options?: InviteGroupMembersOptions): Promise<GroupMutationOutcome> {
    return groupsFn.inviteMembers(this.#ctx, groupId, userIds, options);
  }
  public createGroup(input: CreateGroupInput, options?: DomainCallOptions): Promise<CreateGroupResult> {
    return groupsFn.createGroup(this.#ctx, input, options);
  }
  public updateGroupSettings(input: UpdateGroupSettingsInput, options?: DomainCallOptions): Promise<GroupSettingsUpdateOutcome> {
    return groupsFn.updateSettings(this.#ctx, input, options);
  }
  public scanGroupPosts(groupId: string, options?: ListGroupFeedOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return groupsFn.listGroupFeed(this.#ctx, groupId, options);
  }
  public scanGroupNewsFeed(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<CrossGroupFeedItem>> {
    return groupsFn.listCrossGroupFeed(this.#ctx, options);
  }
  public scanGroupPostsByKeyword(groupId: string, keyword: string, options?: SearchGroupPostsOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return groupsFn.searchGroupPosts(this.#ctx, groupId, keyword, options);
  }
  public schedulePostGroup(input: ScheduleGroupPostInput, options?: DomainCallOptions): Promise<ScheduleGroupPostResult> {
    return groupsFn.scheduleGroupPost(this.#ctx, input, options);
  }
  public scanPendingPosts(groupId: string, options?: ListPendingGroupPostsOptions): Promise<PaginateCursorResult<GroupPendingPostEntry>> {
    return groupsFn.listPendingGroupPosts(this.#ctx, groupId, options);
  }
  public acceptPendingPosts(groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.approvePendingPosts(this.#ctx, groupId, targets, options);
  }
  public acceptPendingPost(groupId: string, target: PendingPostTarget, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.approvePendingPost(this.#ctx, groupId, target, options);
  }
  public removePendingPosts(groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.declinePendingPosts(this.#ctx, groupId, targets, options);
  }
  public approvePostByAuthor(input: ApprovePostByAuthorInput, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.approvePostByAuthor(this.#ctx, input, options);
  }
  public approveParticipant(groupId: string, userId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.approveParticipant(this.#ctx, groupId, userId, options);
  }
  public declineParticipant(groupId: string, userId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.declinePendingMember(this.#ctx, groupId, userId, options);
  }
  public approveAllParticipants(groupId: string, searchQuery?: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.approveAllPendingMembers(this.#ctx, groupId, searchQuery, options);
  }
  public shareAdminRights(groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.inviteGroupAdmin(this.#ctx, groupId, memberId, options);
  }
  public shareModeratorRights(groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.inviteGroupModerator(this.#ctx, groupId, memberId, options);
  }
  public acceptAdminRights(groupId: string, role?: GroupRoleKind, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return groupsFn.acceptGroupRoleInvite(this.#ctx, groupId, role, options);
  }
}
