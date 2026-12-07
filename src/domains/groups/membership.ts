import { MetaGraphError } from '../../core/protocol/errors.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import { type DomainCallOptions, type DomainContext, readPath, requireNonEmpty, requirePositiveId, toExecuteOptions } from '../_shared/context.js';
import { createClientMutationId } from '../_shared/text.js';
import { getGroupBasicInfo, normalizeGroupIdentifier, resolveGroupsActorId } from './info.js';
import type {
  AnswerGroupQuestionsOptions,
  CreateGroupInput,
  CreateGroupResult,
  GroupJoinState,
  GroupMembershipQuestion,
  GroupMembershipQuestionsResult,
  GroupMutationOutcome,
  GroupQuestionAnswerInput,
  GroupSettingsUpdateOutcome,
  InviteGroupMembersOptions,
  JoinGroupOptions,
  JoinGroupResult,
  UpdateGroupSettingsInput,
} from './types.js';

function readJoinState(record: unknown): GroupJoinState | undefined {
  return isRecord(record) ? readString(record, 'viewer_join_state') ?? readString(record, 'viewer_forum_join_state') : undefined;
}

function readVerifiedJoinState(groupRecord: Record<string, unknown>, targetGroupId: string): GroupJoinState {
  const headerGroup = readPath(groupRecord, ['profile_header_renderer.group']);
  const joinActionGroup = readPath(headerGroup, ['join_action.group']) ?? readPath(groupRecord, ['join_action.group']);
  for (const candidate of [groupRecord, headerGroup, joinActionGroup]) {
    if (!isRecord(candidate)) continue;
    const id = readString(candidate, 'id');
    if (id !== undefined && id !== targetGroupId) throw new MetaGraphError({ category: 'upstream', message: 'Group membership target mismatch' });
  }
  const state = readJoinState(groupRecord) ?? readJoinState(headerGroup) ?? readJoinState(joinActionGroup);
  if (!state) throw new MetaGraphError({ category: 'upstream', message: 'Group membership could not be verified' });
  return state;
}

/** Pre-checks join state + target identity and joins `groupId` when eligible. */
export async function joinGroup(ctx: DomainContext, groupId: string, options?: JoinGroupOptions): Promise<JoinGroupResult> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  const actorId = resolveGroupsActorId(ctx, options);
  const currentGroup = await getGroupBasicInfo(ctx, cleanGroupId, options);
  const resolvedGroupId = readString(currentGroup, 'id') ?? cleanGroupId;
  const preState = readVerifiedJoinState(currentGroup, resolvedGroupId);
  if (preState === 'MEMBER' || preState === 'REQUESTED') {
    return { groupId: resolvedGroupId, joined: preState === 'MEMBER', pending: preState === 'REQUESTED', alreadyHandled: true, state: preState, raw: currentGroup };
  }
  const res = await ctx.executor.execute<unknown>(
    'groups.join',
    {
      feedType: 'DISCUSSION',
      groupID: resolvedGroupId,
      input: {
        action_source: 'GROUP_MALL', attribution_id_v2: null, group_id: resolvedGroupId,
        group_share_tracking_params: { app_id: options?.appId ?? '0', exp_id: 'null', is_from_share: false },
        actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      inviteShortLinkKey: options?.inviteShortLinkKey ?? null,
      isChainingRecommendationUnit: false, scale: 1, source: 'GROUP_MALL', renderLocation: 'group_mall',
    },
    toExecuteOptions(options),
  );
  const groupObj = readPath(res.raw.mergedData, ['group_request_to_join.group', 'group']);
  const returnedId = isRecord(groupObj) ? readString(groupObj, 'id') : undefined;
  if (returnedId !== undefined && returnedId !== resolvedGroupId) {
    throw new MetaGraphError({ category: 'upstream', message: 'Group membership target mismatch' });
  }
  const state = readJoinState(groupObj) ?? readJoinState(readPath(groupObj, ['profile_header_renderer.group'])) ?? '';
  return { groupId: resolvedGroupId, joined: state === 'MEMBER', pending: state === 'REQUESTED', alreadyHandled: false, state, raw: res.raw.mergedData };
}

/** Leaves a joined group `groupId`. */
export async function leaveGroup(ctx: DomainContext, groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.leave',
    {
      input: { attribution_id_v2: null, group_id: cleanGroupId, actor_id: actorId, client_mutation_id: createClientMutationId() },
      inviteShortLinkKey: null, isChainingRecommendationUnit: false, ordering: ['viewer_added'], scale: 1, groupID: cleanGroupId,
    },
    toExecuteOptions(options),
  );
  const state = readJoinState(readPath(res.raw.mergedData, ['leave_forum_group.group']));
  return { succeeded: state === 'CAN_JOIN' || state === 'CAN_REQUEST', groupId: cleanGroupId, ...(state !== undefined ? { state } : {}), raw: res.raw.mergedData };
}

/** Cancels a pending group join request for `groupId`. */
export async function cancelPendingJoin(ctx: DomainContext, groupId: string, options?: DomainCallOptions): Promise<GroupMutationOutcome> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.cancelPendingJoin',
    {
      groupID: cleanGroupId, ordering: ['viewer_added'], scale: 1,
      input: { action_source: 'GROUPS_YOUVE_JOINED', group_id: cleanGroupId, readd_policy: 'ALLOW_READD', actor_id: actorId, client_mutation_id: createClientMutationId() },
    },
    toExecuteOptions(options),
  );
  const groupObj = readPath(res.raw.mergedData, ['group_leave.group']);
  const state = readJoinState(groupObj);
  return { succeeded: isRecord(groupObj), groupId: cleanGroupId, ...(state !== undefined ? { state } : {}), raw: res.raw.mergedData };
}

function mapMembershipQuestion(raw: unknown): GroupMembershipQuestion | undefined {
  if (!isRecord(raw)) return undefined;
  const id = readString(raw, 'id') ?? readString(raw, 'question_id');
  if (!id) return undefined;
  const qt = raw['question_text'];
  const question = readString(raw, 'question') ?? (typeof qt === 'string' ? qt : isRecord(qt) ? readString(qt, 'text') : undefined);
  const questionType = readString(raw, 'question_type');
  const options = Array.isArray(raw['question_options']) ? raw['question_options'].filter((x): x is string => typeof x === 'string') : [];
  return { id, ...(question !== undefined ? { question } : {}), ...(questionType !== undefined ? { questionType } : {}), ...(options.length > 0 ? { options } : {}), raw };
}

/** Fetches membership questionnaire prompts and rules agreement status for `groupId`. */
export async function getMembershipQuestions(ctx: DomainContext, groupId: string, options?: DomainCallOptions): Promise<GroupMembershipQuestionsResult> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  const res = await ctx.executor.execute<unknown>('groups.getMembershipQuestions', { group_id: cleanGroupId, scale: 1 }, toExecuteOptions(options));
  const group = readPath(res.raw.mergedData, ['group']);
  const candidate = readPath(group, ['if_viewer_can_see_membership_questions.questions', 'if_viewer_can_see_participation_questions.questions', 'membership_questions']);
  const questions = (Array.isArray(candidate) ? candidate : []).map(mapMembershipQuestion).filter((q): q is GroupMembershipQuestion => q !== undefined);
  return { groupId: cleanGroupId, questions, isRulesAgreementEnabled: isRecord(group) && group['is_rules_agreement_enabled'] === true, raw: res.raw.mergedData };
}

/** Submits answers to membership questions and optional rules agreement for `groupId`. */
export async function answerMembershipQuestions(
  ctx: DomainContext, groupId: string, answers: readonly GroupQuestionAnswerInput[], options?: AnswerGroupQuestionsOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  const agreeToRules = options?.agreeToRules === true;
  if (answers.length === 0 && !agreeToRules) {
    throw new MetaGraphError({ category: 'validation', message: 'Either answers or agreeToRules=true is required' });
  }
  const formattedAnswers = answers.map((entry) => ({
    question_id: requireNonEmpty(entry.questionId, 'questionId'),
    ...(entry.answer !== undefined ? { answer: entry.answer } : {}),
    ...(entry.selectedOptions !== undefined ? { selected_options: entry.selectedOptions } : {}),
  }));
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.answerMembershipQuestions',
    {
      input: {
        answers: formattedAnswers, attribution_id_v2: null, group_id: cleanGroupId,
        rules_agreement_status: agreeToRules ? 'ACCEPT_RULES' : null, actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      inviteShortLinkKey: null, isChainingRecommendationUnit: false, profileID: null, scale: 1, groupID: cleanGroupId,
    },
    toExecuteOptions(options),
  );
  const savedGroup = readPath(res.raw.mergedData, ['group_membership_questions_answers_save.group']);
  const savedAnswers = isRecord(savedGroup) ? savedGroup['viewer_membership_criteria_answers'] : undefined;
  const succeeded = isRecord(savedGroup) && ((Array.isArray(savedAnswers) && savedAnswers.length > 0) || (agreeToRules && formattedAnswers.length === 0));
  return { succeeded, groupId: cleanGroupId, raw: res.raw.mergedData };
}

/** Invites `userIds` (all positive numeric IDs) into `groupId`. */
export async function inviteMembers(
  ctx: DomainContext, groupId: string, userIds: readonly string[], options?: InviteGroupMembersOptions,
): Promise<GroupMutationOutcome> {
  const cleanGroupId = normalizeGroupIdentifier(groupId);
  if (userIds.length === 0) throw new MetaGraphError({ category: 'validation', message: 'At least one userId is required' });
  const cleanUserIds = userIds.map((uid) => requirePositiveId(uid, 'userId'));
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.inviteMembers',
    {
      input: {
        email_addresses: [], group_id: cleanGroupId, source: options?.source ?? 'group_invite_friends',
        user_ids: cleanUserIds, actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      groupID: cleanGroupId,
    },
    toExecuteOptions(options),
  );
  const addedUsers = readPath(res.raw.mergedData, ['group_add_member.added_users']);
  return { succeeded: Array.isArray(addedUsers) && addedUsers.length > 0, groupId: cleanGroupId, targetIds: cleanUserIds, raw: res.raw.mergedData };
}

/** Creates a new group with `name`, `privacy`, and optional `discoverability` or invitees. */
export async function createGroup(ctx: DomainContext, input: CreateGroupInput, options?: DomainCallOptions): Promise<CreateGroupResult> {
  const cleanName = requireNonEmpty(input.name, 'name');
  const members = (input.inviteUserIds ?? []).map((uid) => requirePositiveId(uid, 'inviteUserId'));
  const actorId = resolveGroupsActorId(ctx, options);
  const res = await ctx.executor.execute<unknown>(
    'groups.create',
    {
      input: {
        bulk_invitee_members: [], cover_focus: null, discoverability: input.discoverability ?? 'ANYONE', enable_contextual_actors: false,
        is_forum: false, is_purchaser_automatic_membership_approval_enabled: false, members, name: cleanName, privacy: input.privacy,
        referrer: 'GROUPS_HOME', set_affiliation: false, should_invite_followers: false, actor_id: actorId, client_mutation_id: createClientMutationId(),
      },
      scale: 1,
    },
    toExecuteOptions(options),
  );
  const group = readPath(res.raw.mergedData, ['group_create.group']);
  const createdId = isRecord(group) ? readString(group, 'id') : undefined;
  return { succeeded: isRecord(group), ...(createdId !== undefined ? { groupId: createdId } : {}), raw: res.raw.mergedData };
}

interface SettingAction {
  readonly key: string;
  readonly opKey: string;
  readonly vars: (actorId: string, groupId: string) => Record<string, unknown>;
}

function makeSimpleSetting(key: string, opKey: string, extraInput: Record<string, unknown>, extraVars: Record<string, unknown> = {}): SettingAction {
  return {
    key,
    opKey,
    vars: (actorId, groupId) => ({
      ...extraVars,
      input: { ...extraInput, group_id: groupId, actor_id: actorId, client_mutation_id: createClientMutationId() },
    }),
  };
}

function collectSettingActions(input: UpdateGroupSettingsInput): readonly SettingAction[] {
  const actions: SettingAction[] = [];
  if (input.name !== undefined || input.description !== undefined) {
    const cleanName = input.name !== undefined ? requireNonEmpty(input.name, 'name') : undefined;
    actions.push(makeSimpleSetting('nameAndDescription', 'groups.updateNameAndDescription', {
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(cleanName !== undefined ? { name: cleanName } : {}),
    }, { scale: 1 }));
  }
  if (input.privacy !== undefined) actions.push(makeSimpleSetting('privacy', 'groups.updatePrivacy', { privacy: input.privacy }, { scale: 1 }));
  if (input.discoverability !== undefined) actions.push(makeSimpleSetting('discoverability', 'groups.updateDiscoverability', { discoverability: input.discoverability }, { scale: 1 }));
  if (input.coverPhotoId !== undefined) {
    actions.push(makeSimpleSetting('coverPhoto', 'groups.updateCover', {
      cover_photo_id: requirePositiveId(input.coverPhotoId, 'coverPhotoId'), focus: { x: 0.5, y: 0 },
    }, { feedLocation: 'GROUP', scale: 1, renderLocation: 'group' }));
  }
  if (input.denyPageAsMember !== undefined) actions.push(makeSimpleSetting('denyPageAsMember', 'groups.updatePageJoinPermission', { deny_page_as_member: input.denyPageAsMember }));
  if (input.participantApproval !== undefined) actions.push(makeSimpleSetting('participantApproval', 'groups.updateParticipantApproval', { participant_approval: input.participantApproval }, { currentSection: 'SETTINGS', scale: 1 }));
  if (input.anonymousMode !== undefined) actions.push(makeSimpleSetting('anonymousMode', 'groups.updateAnonymousMode', { setting_type: 'ANONYMOUS_MODE', string_value: input.anonymousMode }));
  if (input.postApprovalMode !== undefined) actions.push(makeSimpleSetting('postApprovalMode', 'groups.updatePostApprovalMode', { setting_type: 'POST_APPROVAL_MODE', string_value: input.postApprovalMode }));
  if (input.postEditApproval !== undefined) actions.push(makeSimpleSetting('postEditApproval', 'groups.updatePostEditApproval', { post_edit_approval_setting: input.postEditApproval }));
  if (input.newMemberGreetingMessage !== undefined) {
    const welcome = requireNonEmpty(input.newMemberGreetingMessage, 'newMemberGreetingMessage');
    const adminProfiles = input.selectedAdminProfileIds?.map((id) => requirePositiveId(id, 'selectedAdminProfileId'));
    actions.push({
      key: 'newMemberGreeting',
      opKey: 'groups.updateNewMemberGreeting',
      vars: (actorId, groupId) => ({
        scale: 1,
        input: {
          actor_id: actorId, client_mutation_id: createClientMutationId(), group_id: groupId, moment_type: 'NEW_MEMBER_GREETING',
          pages_configuration: {
            group_rules: { should_show_group_rules: true },
            welcome_message: { selected_admin_profiles: adminProfiles ?? [actorId], should_hide_group_cover_photo: false, should_show_admin_profile: true, welcome_message: welcome },
          },
        },
      }),
    });
  }
  return actions;
}

/** Updates one or more group configuration settings after upfront input validation. */
export async function updateSettings(ctx: DomainContext, input: UpdateGroupSettingsInput, options?: DomainCallOptions): Promise<GroupSettingsUpdateOutcome> {
  const cleanGroupId = requirePositiveId(input.groupId, 'groupId');
  const actorId = resolveGroupsActorId(ctx, options);
  const actions = collectSettingActions(input);
  if (actions.length === 0) throw new MetaGraphError({ category: 'validation', message: 'At least one group setting must be provided' });
  const applied: string[] = [];
  const results: Record<string, unknown> = {};
  for (const action of actions) {
    const res = await ctx.executor.execute<unknown>(action.opKey, action.vars(actorId, cleanGroupId), toExecuteOptions(options));
    applied.push(action.key);
    results[action.key] = res.raw.mergedData;
  }
  return { groupId: cleanGroupId, applied, results };
}
