import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import type { PaginateCursorResult } from '../_shared/pagination.js';
import {
  listCrossGroupFeed,
  listGroupFeed,
  parseGroupFeedPage,
  scheduleGroupPost,
  searchGroupPosts,
} from './feed.js';
import {
  getGroupAboutInfo,
  getGroupBasicInfo,
  getGroupDiscussionContext,
  getGroupInfo,
  listGroupMembers,
  listGroupSuggestions,
  listJoinedGroups,
  listManagedGroups,
  listPendingGroupJoins,
  listProfileGroups,
  normalizeGroupIdentifier,
  searchGroupsByKeyword,
  searchGroupsByLocation,
  validateGroupIdentifier,
} from './info.js';
import {
  answerMembershipQuestions,
  cancelPendingJoin,
  createGroup,
  getMembershipQuestions,
  inviteMembers,
  joinGroup,
  leaveGroup,
  updateSettings,
} from './membership.js';
import {
  acceptGroupRoleInvite,
  approveAllPendingMembers,
  approveParticipant,
  approvePendingPost,
  approvePendingPosts,
  approvePostByAuthor,
  declinePendingMember,
  declinePendingPosts,
  inviteGroupAdmin,
  inviteGroupModerator,
  listPendingGroupPosts,
} from './moderation.js';
import type {
  AnswerGroupQuestionsOptions,
  ApprovePostByAuthorInput,
  CreateGroupInput,
  CreateGroupResult,
  CrossGroupFeedItem,
  GroupDetailInfo,
  GroupDiscussionContext,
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
} from './types.js';

export type {
  AnswerGroupQuestionsOptions, ApprovePostByAuthorInput, CreateGroupInput, CreateGroupResult,
  CrossGroupFeedItem, GroupAnonymousModeSetting, GroupDetailInfo, GroupDiscoverability,
  GroupDiscussionContext, GroupFeedPageResult, GroupFeedSort, GroupInfoMode, GroupJoinState,
  GroupMediaAttachmentInput, GroupMediaUploader, GroupMemberEntry, GroupMembershipQuestion,
  GroupMembershipQuestionsResult, GroupMutationOutcome, GroupParticipantApprovalSetting,
  GroupPendingJoinEntry, GroupPendingPostEntry, GroupPostApprovalModeSetting,
  GroupPostEditApprovalSetting, GroupPrivacy, GroupQuestionAnswerInput, GroupRoleKind,
  GroupSchedulePostMessage, GroupSearchResult, GroupSettingsUpdateOutcome,
  GroupsPaginationOptions, GroupSuggestionEntry, GroupSummary, InviteGroupMembersOptions,
  JoinGroupOptions, JoinGroupResult, ListGroupFeedOptions, ListGroupMembersOptions,
  ListPendingGroupPostsOptions, ListProfileGroupsOptions, PendingPostTarget,
  ScheduleGroupPostInput, ScheduleGroupPostResult, SearchGroupPostsOptions,
  SearchGroupsByKeywordOptions, SearchGroupsByLocationOptions, UpdateGroupSettingsInput,
} from './types.js';
export {
  validateGroupIdentifier,
  normalizeGroupIdentifier,
  getGroupBasicInfo,
  getGroupAboutInfo,
  getGroupInfo,
  getGroupDiscussionContext,
  listGroupMembers,
  listJoinedGroups,
  listProfileGroups,
  listManagedGroups,
  listPendingGroupJoins,
  searchGroupsByKeyword,
  searchGroupsByLocation,
  listGroupSuggestions,
} from './info.js';
export {
  joinGroup,
  leaveGroup,
  cancelPendingJoin,
  getMembershipQuestions,
  answerMembershipQuestions,
  inviteMembers,
  createGroup,
  updateSettings,
} from './membership.js';
export {
  parseGroupFeedPage,
  listGroupFeed,
  listCrossGroupFeed,
  searchGroupPosts,
  scheduleGroupPost,
} from './feed.js';
export {
  listPendingGroupPosts,
  approvePendingPosts,
  approvePendingPost,
  declinePendingPosts,
  approvePostByAuthor,
  approveParticipant,
  declinePendingMember,
  approveAllPendingMembers,
  inviteGroupAdmin,
  inviteGroupModerator,
  acceptGroupRoleInvite,
} from './moderation.js';

/** Bound groups domain facade exposed on `MetaGraphClient.domains.groups`. */
export interface GroupsDomain {
  validateGroupIdentifier: typeof validateGroupIdentifier;
  normalizeGroupIdentifier: typeof normalizeGroupIdentifier;
  parseGroupFeedPage: typeof parseGroupFeedPage;
  getGroupBasicInfo(groupId: string, options?: DomainCallOptions & { readonly currentSection?: string }): Promise<Record<string, unknown>>;
  getGroupAboutInfo(groupId: string, options?: DomainCallOptions): Promise<Record<string, unknown>>;
  getGroupInfo(groupId: string, mode?: GroupInfoMode, options?: DomainCallOptions): Promise<GroupDetailInfo>;
  getGroupDiscussionContext(groupId: string, options?: DomainCallOptions): Promise<GroupDiscussionContext>;
  listGroupMembers(groupId: string, options?: ListGroupMembersOptions): Promise<PaginateCursorResult<GroupMemberEntry>>;
  listJoinedGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>>;
  listProfileGroups(options: ListProfileGroupsOptions): Promise<PaginateCursorResult<GroupSummary>>;
  listManagedGroups(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSummary>>;
  listPendingGroupJoins(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupPendingJoinEntry>>;
  searchGroupsByKeyword(keyword: string, options?: SearchGroupsByKeywordOptions): Promise<PaginateCursorResult<GroupSearchResult>>;
  searchGroupsByLocation(keyword: string, options: SearchGroupsByLocationOptions): Promise<PaginateCursorResult<GroupSearchResult>>;
  listGroupSuggestions(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<GroupSuggestionEntry>>;
  joinGroup(groupId: string, options?: JoinGroupOptions): Promise<JoinGroupResult>;
  leaveGroup(groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  cancelPendingJoin(groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  getMembershipQuestions(groupId: string, options?: DomainCallOptions): Promise<GroupMembershipQuestionsResult>;
  answerMembershipQuestions(groupId: string, answers: readonly GroupQuestionAnswerInput[], options?: AnswerGroupQuestionsOptions): Promise<GroupMutationOutcome>;
  inviteMembers(groupId: string, userIds: readonly string[], options?: InviteGroupMembersOptions): Promise<GroupMutationOutcome>;
  createGroup(input: CreateGroupInput, options?: DomainCallOptions): Promise<CreateGroupResult>;
  updateSettings(input: UpdateGroupSettingsInput, options?: DomainCallOptions): Promise<GroupSettingsUpdateOutcome>;
  listGroupFeed(groupId: string, options?: ListGroupFeedOptions): Promise<PaginateCursorResult<Record<string, unknown>>>;
  listCrossGroupFeed(options?: GroupsPaginationOptions): Promise<PaginateCursorResult<CrossGroupFeedItem>>;
  searchGroupPosts(groupId: string, keyword: string, options?: SearchGroupPostsOptions): Promise<PaginateCursorResult<Record<string, unknown>>>;
  scheduleGroupPost(input: ScheduleGroupPostInput, options?: DomainCallOptions): Promise<ScheduleGroupPostResult>;
  listPendingGroupPosts(groupId: string, options?: ListPendingGroupPostsOptions): Promise<PaginateCursorResult<GroupPendingPostEntry>>;
  approvePendingPosts(groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  approvePendingPost(groupId: string, target: PendingPostTarget, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  declinePendingPosts(groupId: string, targets: readonly PendingPostTarget[], options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  approvePostByAuthor(input: ApprovePostByAuthorInput, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  approveParticipant(groupId: string, userId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  declinePendingMember(groupId: string, userId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  approveAllPendingMembers(groupId: string, searchQuery?: string, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  inviteGroupAdmin(groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  inviteGroupModerator(groupId: string, memberId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
  acceptGroupRoleInvite(groupId: string, role?: GroupRoleKind, options?: DomainCallOptions): Promise<GroupMutationOutcome>;
}

/** Creates a `DomainContext`-bound `GroupsDomain` instance. */
export function createGroupsDomain(ctx: DomainContext): GroupsDomain {
  return {
    validateGroupIdentifier,
    normalizeGroupIdentifier,
    parseGroupFeedPage,
    getGroupBasicInfo: (groupId, options) => getGroupBasicInfo(ctx, groupId, options),
    getGroupAboutInfo: (groupId, options) => getGroupAboutInfo(ctx, groupId, options),
    getGroupInfo: (groupId, mode, options) => getGroupInfo(ctx, groupId, mode, options),
    getGroupDiscussionContext: (groupId, options) => getGroupDiscussionContext(ctx, groupId, options),
    listGroupMembers: (groupId, options) => listGroupMembers(ctx, groupId, options),
    listJoinedGroups: (options) => listJoinedGroups(ctx, options),
    listProfileGroups: (options) => listProfileGroups(ctx, options),
    listManagedGroups: (options) => listManagedGroups(ctx, options),
    listPendingGroupJoins: (options) => listPendingGroupJoins(ctx, options),
    searchGroupsByKeyword: (keyword, options) => searchGroupsByKeyword(ctx, keyword, options),
    searchGroupsByLocation: (keyword, options) => searchGroupsByLocation(ctx, keyword, options),
    listGroupSuggestions: (options) => listGroupSuggestions(ctx, options),
    joinGroup: (groupId, options) => joinGroup(ctx, groupId, options),
    leaveGroup: (groupId, options) => leaveGroup(ctx, groupId, options),
    cancelPendingJoin: (groupId, options) => cancelPendingJoin(ctx, groupId, options),
    getMembershipQuestions: (groupId, options) => getMembershipQuestions(ctx, groupId, options),
    answerMembershipQuestions: (groupId, answers, options) => answerMembershipQuestions(ctx, groupId, answers, options),
    inviteMembers: (groupId, userIds, options) => inviteMembers(ctx, groupId, userIds, options),
    createGroup: (input, options) => createGroup(ctx, input, options),
    updateSettings: (input, options) => updateSettings(ctx, input, options),
    listGroupFeed: (groupId, options) => listGroupFeed(ctx, groupId, options),
    listCrossGroupFeed: (options) => listCrossGroupFeed(ctx, options),
    searchGroupPosts: (groupId, keyword, options) => searchGroupPosts(ctx, groupId, keyword, options),
    scheduleGroupPost: (input, options) => scheduleGroupPost(ctx, input, options),
    listPendingGroupPosts: (groupId, options) => listPendingGroupPosts(ctx, groupId, options),
    approvePendingPosts: (groupId, targets, options) => approvePendingPosts(ctx, groupId, targets, options),
    approvePendingPost: (groupId, target, options) => approvePendingPost(ctx, groupId, target, options),
    declinePendingPosts: (groupId, targets, options) => declinePendingPosts(ctx, groupId, targets, options),
    approvePostByAuthor: (input, options) => approvePostByAuthor(ctx, input, options),
    approveParticipant: (groupId, userId, options) => approveParticipant(ctx, groupId, userId, options),
    declinePendingMember: (groupId, userId, options) => declinePendingMember(ctx, groupId, userId, options),
    approveAllPendingMembers: (groupId, searchQuery, options) => approveAllPendingMembers(ctx, groupId, searchQuery, options),
    inviteGroupAdmin: (groupId, memberId, options) => inviteGroupAdmin(ctx, groupId, memberId, options),
    inviteGroupModerator: (groupId, memberId, options) => inviteGroupModerator(ctx, groupId, memberId, options),
    acceptGroupRoleInvite: (groupId, role, options) => acceptGroupRoleInvite(ctx, groupId, role, options),
  };
}
