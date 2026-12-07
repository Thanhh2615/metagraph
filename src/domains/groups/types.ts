import type { DomainCallOptions, DomainContext } from '../_shared/context.js';
import type { SpinTextOptions } from '../_shared/text.js';

/** Query depth mode supported by `getGroupInfo`. */
export type GroupInfoMode = 'BASIC' | 'ADVANCE' | 'ALL';

/** Visibility privacy level for group creation or settings. */
export type GroupPrivacy = 'PUBLIC' | 'PRIVATE';

/** Search discoverability level for a group. */
export type GroupDiscoverability = 'ANYONE' | 'MEMBERS_ONLY';

/** Viewer join state reported on group headers and membership mutations. */
export type GroupJoinState = 'MEMBER' | 'REQUESTED' | 'CAN_JOIN' | 'CAN_REQUEST' | string;

/** Sort order supported by `listGroupFeed`. */
export type GroupFeedSort = 'TOP_POSTS' | 'CHRONOLOGICAL';

/** Participant approval rule setting. */
export type GroupParticipantApprovalSetting = 'AUTOMATIC' | 'ADMIN_APPROVAL_REQUIRED' | string;

/** Anonymous posting mode setting. */
export type GroupAnonymousModeSetting = 'ON' | 'OFF' | string;

/** Post approval mode setting. */
export type GroupPostApprovalModeSetting = 'NONE' | 'ALL_POSTS' | string;

/** Edited-post approval mode setting. */
export type GroupPostEditApprovalSetting = 'NO_APPROVAL' | 'REQUIRE_APPROVAL' | string;

/** Role kind for admin/moderator invitations. */
export type GroupRoleKind = 'ADMIN' | 'MODERATOR';

/** Shared cursor-pagination options for group directory, member, and feed queries. */
export interface GroupsPaginationOptions extends DomainCallOptions {
  readonly cursor?: string;
  readonly maxPages?: number;
  readonly maxItems?: number;
  readonly delayMs?: number;
}

/** Normalized group summary returned by list and search operations. */
export interface GroupSummary {
  readonly id: string;
  readonly name: string;
  readonly url?: string;
  readonly viewerJoinState?: GroupJoinState;
  readonly raw: unknown;
}

/** Detailed group metadata normalized from basic and about queries. */
export interface GroupDetailInfo {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
  readonly privacy?: string;
  readonly memberCount?: number;
  readonly viewerJoinState?: GroupJoinState;
  readonly basicRaw?: unknown;
  readonly aboutRaw?: unknown;
  readonly completeness: 'complete' | 'partial';
}

/** Discussion root context including anonymous posting status. */
export interface GroupDiscussionContext {
  readonly groupId: string;
  readonly viewerJoinState?: GroupJoinState;
  readonly canPostAnonymously?: boolean;
  readonly raw: unknown;
}

/** Group member entry returned by `listGroupMembers`. */
export interface GroupMemberEntry {
  readonly id: string;
  readonly name?: string;
  readonly url?: string;
  readonly raw: unknown;
}

/** Pending join-request group entry returned by `listPendingGroupJoins`. */
export interface GroupPendingJoinEntry {
  readonly id: string;
  readonly name?: string;
  readonly raw: unknown;
}

/** Group search entry returned by keyword or location searches. */
export interface GroupSearchResult {
  readonly id?: string;
  readonly name?: string;
  readonly raw: unknown;
}

/** Suggested group entry returned by `listGroupSuggestions`. */
export interface GroupSuggestionEntry {
  readonly groupId: string;
  readonly name?: string;
  readonly raw: unknown;
}

/** Options for `listGroupMembers`. */
export interface ListGroupMembersOptions extends GroupsPaginationOptions {
  readonly count?: number;
}

/** Options for `listProfileGroups`. */
export interface ListProfileGroupsOptions extends GroupsPaginationOptions {
  readonly collectionToken: string;
  readonly count?: number;
}

/** Options for `searchGroupsByKeyword`. */
export interface SearchGroupsByKeywordOptions extends GroupsPaginationOptions {
  readonly count?: number;
  readonly filters?: readonly string[];
}

/** Options for `searchGroupsByLocation`. */
export interface SearchGroupsByLocationOptions extends GroupsPaginationOptions {
  readonly locationId?: string;
  readonly locationQuery?: string;
  readonly count?: number;
}

/** Options for `joinGroup`. */
export interface JoinGroupOptions extends DomainCallOptions {
  readonly appId?: string;
  readonly inviteShortLinkKey?: string;
}

/** Outcome returned by `joinGroup`. */
export interface JoinGroupResult {
  readonly groupId: string;
  readonly joined: boolean;
  readonly pending: boolean;
  readonly alreadyHandled: boolean;
  readonly state: GroupJoinState;
  readonly raw: unknown;
}

/** Membership question definition returned by `getMembershipQuestions`. */
export interface GroupMembershipQuestion {
  readonly id: string;
  readonly question?: string;
  readonly questionType?: string;
  readonly options?: readonly string[];
  readonly raw: unknown;
}

/** Result returned by `getMembershipQuestions`. */
export interface GroupMembershipQuestionsResult {
  readonly groupId: string;
  readonly questions: readonly GroupMembershipQuestion[];
  readonly isRulesAgreementEnabled: boolean;
  readonly raw: unknown;
}

/** Answer entry submitted to `answerMembershipQuestions`. */
export interface GroupQuestionAnswerInput {
  readonly questionId: string;
  readonly answer?: string;
  readonly selectedOptions?: readonly string[];
}

/** Options for `answerMembershipQuestions`. */
export interface AnswerGroupQuestionsOptions extends DomainCallOptions {
  readonly agreeToRules?: boolean;
}

/** Options for `inviteMembers`. */
export interface InviteGroupMembersOptions extends DomainCallOptions {
  readonly source?: string;
}

/** Input payload for `createGroup`. */
export interface CreateGroupInput {
  readonly name: string;
  readonly privacy: GroupPrivacy;
  readonly discoverability?: GroupDiscoverability;
  readonly inviteUserIds?: readonly string[];
}

/** Outcome returned by `createGroup`. */
export interface CreateGroupResult {
  readonly succeeded: boolean;
  readonly groupId?: string;
  readonly raw: unknown;
}

/** Input payload for `updateSettings`. */
export interface UpdateGroupSettingsInput {
  readonly groupId: string;
  readonly name?: string;
  readonly description?: string;
  readonly privacy?: GroupPrivacy;
  readonly discoverability?: GroupDiscoverability;
  readonly coverPhotoId?: string;
  readonly denyPageAsMember?: boolean;
  readonly participantApproval?: GroupParticipantApprovalSetting;
  readonly anonymousMode?: GroupAnonymousModeSetting;
  readonly postApprovalMode?: GroupPostApprovalModeSetting;
  readonly postEditApproval?: GroupPostEditApprovalSetting;
  readonly newMemberGreetingMessage?: string;
  readonly selectedAdminProfileIds?: readonly string[];
}

/** Per-setting result recorded by `updateSettings`. */
export interface GroupSettingsUpdateOutcome {
  readonly groupId: string;
  readonly applied: readonly string[];
  readonly results: Readonly<Record<string, unknown>>;
}

/** Result returned by `parseGroupFeedPage`. */
export interface GroupFeedPageResult {
  readonly items: readonly Record<string, unknown>[];
  readonly hasNextPage: boolean;
  readonly endCursor?: string;
}

/** Options for `listGroupFeed`. */
export interface ListGroupFeedOptions extends GroupsPaginationOptions {
  readonly sort?: GroupFeedSort;
  readonly count?: number;
}

/** Normalized item returned by `listCrossGroupFeed`. */
export interface CrossGroupFeedItem {
  readonly id: string;
  readonly postId?: string;
  readonly text?: string;
  readonly group?: { readonly id?: string; readonly name?: string };
  readonly raw: unknown;
}

/** Options for `searchGroupPosts`. */
export interface SearchGroupPostsOptions extends GroupsPaginationOptions {
  readonly recentOnly?: boolean;
  readonly count?: number;
}

/** Message input accepted by `scheduleGroupPost`. */
export type GroupSchedulePostMessage =
  | string
  | {
      readonly text: string;
      readonly spin?: boolean | SpinTextOptions;
    };

/** Pre-uploaded attachment descriptor accepted by `scheduleGroupPost`. */
export interface GroupMediaAttachmentInput {
  readonly photoId?: string;
  readonly videoId?: string;
  readonly rawAttachment?: Readonly<Record<string, unknown>>;
}

/** Optional external media-upload port injected into `scheduleGroupPost`. */
export type GroupMediaUploader = (
  ctx: DomainContext,
  files: readonly string[],
  options?: DomainCallOptions,
) => Promise<readonly Record<string, unknown>[]>;

/** Input payload for `scheduleGroupPost`. */
export interface ScheduleGroupPostInput {
  readonly groupId: string;
  readonly scheduledPublishTime: number | Date;
  readonly message: GroupSchedulePostMessage;
  readonly mediaIds?: readonly string[];
  readonly mediaFiles?: readonly string[];
  readonly attachments?: readonly GroupMediaAttachmentInput[];
  readonly tagUserIds?: readonly string[];
  readonly uploadMedia?: GroupMediaUploader;
}

/** Result returned by `scheduleGroupPost`. */
export interface ScheduleGroupPostResult {
  readonly succeeded: boolean;
  readonly groupId: string;
  readonly postId?: string;
  readonly scheduledPublishTime: number;
  readonly message: string;
  readonly raw: unknown;
}

/** Pending post item returned by `listPendingGroupPosts`. */
export interface GroupPendingPostEntry {
  readonly id: string;
  readonly postId?: string;
  readonly authorId?: string;
  readonly raw: unknown;
}

/** Options for `listPendingGroupPosts`. */
export interface ListPendingGroupPostsOptions extends GroupsPaginationOptions {
  readonly authorId?: string;
  readonly count?: number;
}

/** Target descriptor accepted by `approvePendingPosts` and `declinePendingPosts`. */
export type PendingPostTarget =
  | string
  | {
      readonly postId: string;
      readonly authorId: string;
    };

/** Input payload for `approvePostByAuthor`. */
export interface ApprovePostByAuthorInput {
  readonly groupId: string;
  readonly postId: string;
  readonly authorId: string;
  readonly trustAuthor?: boolean;
}

/** Standardized outcome returned by group membership and moderation mutations. */
export interface GroupMutationOutcome {
  readonly succeeded: boolean;
  readonly groupId: string;
  readonly targetIds?: readonly string[];
  readonly state?: string;
  readonly raw: unknown;
}
