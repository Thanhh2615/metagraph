import type { DomainCallOptions } from '../domains/_shared/context.js';
import type { PaginateCursorResult } from '../domains/_shared/pagination.js';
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
  GroupsDomain,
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

/** Familiar community group membership, feed, and moderation API wrapper over `GroupsDomain`. */
export class GroupApi {
  readonly #groups: GroupsDomain;
  public constructor(groups: GroupsDomain) { this.#groups = groups; }

  public validateGroupId(identifier: string, fieldName?: string): string {
    return this.#groups.validateGroupIdentifier(identifier, fieldName);
  }
  public normalizeGroupId(raw: string, fieldName?: string): string {
    return this.#groups.normalizeGroupIdentifier(raw, fieldName);
  }
  public parseGroupFeedPage(response: unknown, groupId: string): GroupFeedPageResult {
    return this.#groups.parseGroupFeedPage(response, groupId);
  }
  public getGroupBasicInfo(groupId: string, options?: DomainCallOptions & { readonly currentSection?: string }): Promise<Record<string, unknown>> {
    return this.#groups.getGroupBasicInfo(groupId, options);
  }
  public getGroupAboutInfo(groupId: string, options?: DomainCallOptions): Promise<Record<string, unknown>> {
    return this.#groups.getGroupAboutInfo(groupId, options);
  }
  public scanGroupInfo(groupId: string, mode?: GroupInfoMode, options?: DomainCallOptions): Promise<GroupDetailInfo> {
    return this.#groups.getGroupInfo(groupId, mode, options);
  }
  public getGroupDiscussionContext(groupId: string, options?: DomainCallOptions): Promise<GroupDiscussionContext> {
    return this.#groups.getGroupDiscussionContext(groupId, options);
  }
  public scanGroupMembers(groupId: string, options?: ListGroupMembersOptions): Promise<PaginateCursorResult<GroupMemberEntry>> {
    return this.#groups.listGroupMembers(groupId, options);
  }
  public scanJoinedGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>> {
    return this.#groups.listJoinedGroups(options);
  }
  public scanGroupsByProfile(options: ListProfileGroupsOptions): Promise<PaginateCursorResult<GroupSummary>> {
    return this.#groups.listProfileGroups(options);
  }
  public scanManagedGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>> {
    return this.#groups.listManagedGroups(options);
  }
  public scanPendingGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupPendingJoinEntry>> {
    return this.#groups.listPendingGroupJoins(options);
  }
  public scanGroupsByKeyword(keyword: string, options?: SearchGroupsByKeywordOptions): Promise<PaginateCursorResult<GroupSearchResult>> {
    return this.#groups.searchGroupsByKeyword(keyword, options);
  }
  public scanGroupsByLocation(keyword: string, options: SearchGroupsByLocationOptions): Promise<PaginateCursorResult<GroupSearchResult>> {
    return this.#groups.searchGroupsByLocation(keyword, options);
  }
  public scanGroupSuggestions(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSuggestionEntry>> {
    return this.#groups.listGroupSuggestions(options);
  }
  public joinGroup(groupId: string, options?: JoinGroupOptions): Promise<JoinGroupResult> {
    return this.#groups.joinGroup(groupId, options);
  }
  public leaveGroup(groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.leaveGroup(groupId, options);
  }
  public leavePendingGroup(groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.cancelPendingJoin(groupId, options);
  }
  public scanJoinQuestions(groupId: string, options?: DomainCallOptions): Promise<GroupMembershipQuestionsResult> {
    return this.#groups.getMembershipQuestions(groupId, options);
  }
  public answerJoinQuestions(groupId: string, answers: readonly GroupQuestionAnswerInput[], options?: AnswerGroupQuestionsOptions): Promise<GroupMutationOutcome> {
    return this.#groups.answerMembershipQuestions(groupId, answers, options);
  }
  public inviteFriendsToGroup(groupId: string, userIds: readonly string[], options?: InviteGroupMembersOptions): Promise<GroupMutationOutcome> {
    return this.#groups.inviteMembers(groupId, userIds, options);
  }
  public createGroup(input: CreateGroupInput, options?: DomainCallOptions): Promise<CreateGroupResult> {
    return this.#groups.createGroup(input, options);
  }
  public updateGroupSettings(input: UpdateGroupSettingsInput, options?: DomainCallOptions): Promise<GroupSettingsUpdateOutcome> {
    return this.#groups.updateSettings(input, options);
  }
  public scanGroupPosts(groupId: string, options?: ListGroupFeedOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return this.#groups.listGroupFeed(groupId, options);
  }
  public scanGroupNewsFeed(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<CrossGroupFeedItem>> {
    return this.#groups.listCrossGroupFeed(options);
  }
  public scanGroupPostsByKeyword(groupId: string, keyword: string, options?: SearchGroupPostsOptions): Promise<PaginateCursorResult<Record<string, unknown>>> {
    return this.#groups.searchGroupPosts(groupId, keyword, options);
  }
  public schedulePostGroup(input: ScheduleGroupPostInput, options?: DomainCallOptions): Promise<ScheduleGroupPostResult> {
    return this.#groups.scheduleGroupPost(input, options);
  }
  public scanPendingPosts(groupId: string, options?: ListPendingGroupPostsOptions): Promise<PaginateCursorResult<GroupPendingPostEntry>> {
    return this.#groups.listPendingGroupPosts(groupId, options);
  }
  public acceptPendingPosts(groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.approvePendingPosts(groupId, targets, options);
  }
  public acceptPendingPost(groupId: string, target: PendingPostTarget, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.approvePendingPost(groupId, target, options);
  }
  public removePendingPosts(groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.declinePendingPosts(groupId, targets, options);
  }
  public approvePostByAuthor(input: ApprovePostByAuthorInput, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.approvePostByAuthor(input, options);
  }
  public approveParticipant(groupId: string, userId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.approveParticipant(groupId, userId, options);
  }
  public declineParticipant(groupId: string, userId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.declinePendingMember(groupId, userId, options);
  }
  public approveAllParticipants(groupId: string, searchQuery?: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.approveAllPendingMembers(groupId, searchQuery, options);
  }
  public shareAdminRights(groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.inviteGroupAdmin(groupId, memberId, options);
  }
  public shareModeratorRights(groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.inviteGroupModerator(groupId, memberId, options);
  }
  public acceptAdminRights(groupId: string, role?: GroupRoleKind, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
    return this.#groups.acceptGroupRoleInvite(groupId, role, options);
  }
}
