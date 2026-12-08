import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { GroupApi } from '../../src/api/group.api.js';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type { TransportAdapter, GraphRequest } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import type { DomainContext } from '../../src/domains/_shared/context.js';
import {
  acceptGroupRoleInvite,
  answerMembershipQuestions,
  approveAllPendingMembers,
  approveParticipant,
  approvePendingPost,
  approvePendingPosts,
  approvePostByAuthor,
  cancelPendingJoin,
  createGroup,
  declinePendingMember,
  declinePendingPosts,
  getGroupDiscussionContext,
  getGroupInfo,
  getMembershipQuestions,
  inviteGroupAdmin,
  inviteGroupModerator,
  inviteMembers,
  joinGroup,
  leaveGroup,
  listCrossGroupFeed,
  listGroupFeed,
  listGroupMembers,
  listGroupSuggestions,
  listJoinedGroups,
  listManagedGroups,
  listPendingGroupJoins,
  listPendingGroupPosts,
  listProfileGroups,
  parseGroupFeedPage,
  scheduleGroupPost,
  searchGroupPosts,
  searchGroupsByKeyword,
  searchGroupsByLocation,
  updateSettings,
  validateGroupIdentifier,
} from '../../src/domains/groups/index.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import { validateManifestDocument, validatePresetDocument } from '../../src/registry/validator.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

async function buildGroupsRegistry(): Promise<OperationRegistry> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const groupsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/groups.json'), 'utf8'),
  );
  const presets = validatePresetDocument(presetsRaw);
  const manifest = validateManifestDocument(groupsRaw, new Set(Object.keys(presets)));
  return OperationRegistry.create({ bundled: { presets, operations: manifest.operations } });
}

async function createGroupsTestContext(
  handler: (req: GraphRequest) => unknown,
  actorId = '10001',
): Promise<{ readonly ctx: DomainContext; readonly requests: GraphRequest[]; readonly registry: OperationRegistry }> {
  const registry = await buildGroupsRegistry();
  const requests: GraphRequest[] = [];
  const session = new SessionStore({
    cookies: `session_uid=${actorId}`,
    fetcher: async () => ({ tokens: { csrfToken: 'csrf-1', lsdToken: 'lsd-1' } }),
  });
  const transport: TransportAdapter = {
    name: 'http',
    send: async (request) => {
      requests.push(request);
      return {
        status: 200,
        body: JSON.stringify(handler(request)),
      };
    },
  };
  const executor = new GraphExecutor({ registry, session, httpTransport: transport });
  return { ctx: { executor, session }, requests, registry };
}

describe('domains/groups info and discovery', () => {
  it('validates group identifiers strictly', () => {
    expect(validateGroupIdentifier('123456')).toBe('123456');
    expect(validateGroupIdentifier('tech.community_01-dev')).toBe('tech.community_01-dev');
    expect(() => validateGroupIdentifier('')).toThrow(MetaGraphError);
    expect(() => validateGroupIdentifier('bad/path')).toThrow(MetaGraphError);
    expect(() => validateGroupIdentifier('a'.repeat(101))).toThrow(MetaGraphError);
  });

  it('fetches group info (complete and partial), discussion context, members, joined, managed, pending, search, and suggestions', async () => {
    const { ctx, registry } = await createGroupsTestContext((req) => {
      switch (req.operationKey) {
        case 'groups.getBasicInfo':
          return {
            data: {
              group: {
                id: '555001',
                name: 'Engineering Guild',
                viewer_join_state: 'CAN_JOIN',
              },
            },
          };
        case 'groups.getAboutInfo':
          return {
            data: {
              group: {
                id: '555001',
                description: { text: 'Systems engineering notes' },
                privacy_info: { title: { text: 'PUBLIC' } },
                group_member_profiles: { count: 42 },
              },
            },
          };
        case 'groups.getDiscussionContext':
          return {
            data: {
              group: {
                id: '555001',
                viewer_join_state: 'MEMBER',
                anonymous_posting_enabled: true,
              },
            },
          };
        case 'groups.listMembers':
          return {
            data: {
              node: {
                new_members: {
                  edges: [{ node: { id: '8001', name: 'Member One' } }],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'groups.listJoined':
          return {
            data: {
              viewer: {
                all_joined_groups: {
                  tab_groups_list: {
                    edges: [{ node: { id: '555001', name: 'Engineering Guild' } }],
                    page_info: { has_next_page: false, end_cursor: null },
                  },
                },
              },
            },
          };
        case 'groups.listProfileCollection':
          return {
            data: {
              node: {
                pageItems: {
                  edges: [{ node: { id: '555002', name: 'Profile Group' } }],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'groups.listManaged':
          return {
            data: {
              viewer: {
                groups_tab: {
                  tab_groups_list: {
                    edges: [{ node: { id: '555003', name: 'Managed Group' } }],
                    page_info: { has_next_page: false, end_cursor: null },
                  },
                },
              },
            },
          };
        case 'groups.listPendingJoins':
          return {
            data: {
              viewer: {
                pending_groups: {
                  edges: [{ node: { id: '555004', name: 'Pending Group' } }],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'groups.locationTypeahead':
          return {
            data: {
              city_street_search: {
                street_results: {
                  edges: [{ node: { page: { id: '99100', name: 'Hanoi' } } }],
                },
              },
            },
          };
        case 'groups.searchByKeyword':
        case 'groups.searchByLocation':
          return {
            data: {
              serpResponse: {
                results: {
                  edges: [
                    { rendering_strategy: { view_model: { id: '555005', name: 'Matched Group' } } },
                  ],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'groups.listSuggestions':
          return {
            data: {
              viewer: {
                more_suggestions: {
                  discover_tab: {
                    units: {
                      edges: [{ node: { group: { id: '555006', name: 'Suggested Group' } } }],
                      page_info: { has_next_page: false, end_cursor: null },
                    },
                  },
                },
              },
            },
          };
        default:
          return { data: {} };
      }
    });

    expect(registry.resolve('groups.getBasicInfo').docId).toBe('1000000000004001');
    const detail = await getGroupInfo(ctx, '555001');
    expect(detail).toMatchObject({
      id: '555001',
      name: 'Engineering Guild',
      description: 'Systems engineering notes',
      privacy: 'PUBLIC',
      memberCount: 42,
      completeness: 'complete',
    });

    const discussion = await getGroupDiscussionContext(ctx, '555001');
    expect(discussion.canPostAnonymously).toBe(true);

    expect((await listGroupMembers(ctx, '555001')).items[0]?.id).toBe('8001');
    expect((await listJoinedGroups(ctx)).items[0]?.id).toBe('555001');
    expect((await listProfileGroups(ctx, { collectionToken: 'tok-1' })).items[0]?.id).toBe('555002');
    expect((await listManagedGroups(ctx)).items[0]?.id).toBe('555003');
    expect((await listPendingGroupJoins(ctx)).items[0]?.id).toBe('555004');
    expect((await searchGroupsByKeyword(ctx, 'eng')).items[0]?.id).toBe('555005');
    expect((await searchGroupsByLocation(ctx, 'eng', { locationQuery: 'Hanoi' })).items[0]?.id).toBe('555005');
    expect((await listGroupSuggestions(ctx)).items[0]?.groupId).toBe('555006');
  });
});

describe('domains/groups membership and settings', () => {
  it('pre-checks join state, aborts target ID mismatch, and skips duplicate join mutations', async () => {
    const { ctx: alreadyMemberCtx, requests: alreadyRequests } = await createGroupsTestContext(() => ({
      data: {
        group: {
          id: '555001',
          viewer_join_state: 'MEMBER',
        },
      },
    }));
    const skipped = await joinGroup(alreadyMemberCtx, '555001');
    expect(skipped).toMatchObject({
      groupId: '555001',
      joined: true,
      alreadyHandled: true,
      state: 'MEMBER',
    });
    expect(alreadyRequests.map((r) => r.operationKey)).toEqual(['groups.getBasicInfo']);

    const { ctx: mismatchCtx } = await createGroupsTestContext(() => ({
      data: {
        group: {
          id: '999999',
          viewer_join_state: 'CAN_JOIN',
        },
      },
    }));
    await expect(joinGroup(mismatchCtx, '555001')).rejects.toMatchObject({ category: 'upstream' });
  });

  it('executes join, leave, cancelPendingJoin, membership questions, invite, createGroup, and updateSettings', async () => {
    const calls: string[] = [];
    const { ctx } = await createGroupsTestContext((req) => {
      if (req.operationKey) calls.push(req.operationKey);
      switch (req.operationKey) {
        case 'groups.getBasicInfo':
          return { data: { group: { id: '555001', viewer_join_state: 'CAN_JOIN' } } };
        case 'groups.join':
          return { data: { group_request_to_join: { group: { id: '555001', viewer_join_state: 'REQUESTED' } } } };
        case 'groups.leave':
          return { data: { leave_forum_group: { group: { id: '555001', viewer_join_state: 'CAN_JOIN' } } } };
        case 'groups.cancelPendingJoin':
          return { data: { group_leave: { group: { id: '555001', viewer_join_state: 'CAN_JOIN' } } } };
        case 'groups.getMembershipQuestions':
          return {
            data: {
              group: {
                id: '555001',
                is_rules_agreement_enabled: true,
                if_viewer_can_see_membership_questions: {
                  questions: [{ id: 'q1', question: 'Why join?' }],
                },
              },
            },
          };
        case 'groups.answerMembershipQuestions':
          return {
            data: {
              group_membership_questions_answers_save: {
                group: { id: '555001', viewer_membership_criteria_answers: [{ question_id: 'q1' }] },
              },
            },
          };
        case 'groups.inviteMembers':
          return { data: { group_add_member: { added_users: [{ id: '8001' }] } } };
        case 'groups.create':
          return { data: { group_create: { group: { id: '555999' } } } };
        default:
          return { data: { group_edit: { group: { id: '555001' } } } };
      }
    });

    const joined = await joinGroup(ctx, '555001');
    expect(joined).toMatchObject({ pending: true, alreadyHandled: false, state: 'REQUESTED' });
    expect((await leaveGroup(ctx, '555001')).succeeded).toBe(true);
    expect((await cancelPendingJoin(ctx, '555001')).succeeded).toBe(true);

    const qs = await getMembershipQuestions(ctx, '555001');
    expect(qs.questions).toHaveLength(1);
    expect(qs.isRulesAgreementEnabled).toBe(true);

    const answered = await answerMembershipQuestions(
      ctx,
      '555001',
      [{ questionId: 'q1', answer: 'To learn' }],
      { agreeToRules: true },
    );
    expect(answered.succeeded).toBe(true);

    const invited = await inviteMembers(ctx, '555001', ['8001', '8002']);
    expect(invited.succeeded).toBe(true);

    const created = await createGroup(ctx, { name: 'New Group', privacy: 'PRIVATE', discoverability: 'ANYONE' });
    expect(created).toMatchObject({ succeeded: true, groupId: '555999' });

    const updated = await updateSettings(ctx, {
      groupId: '555001',
      name: 'Renamed Group',
      privacy: 'PUBLIC',
      anonymousMode: 'ON',
    });
    expect(updated.applied).toEqual(['nameAndDescription', 'privacy', 'anonymousMode']);
    expect(calls).toContain('groups.updateNameAndDescription');
    expect(calls).toContain('groups.updatePrivacy');
    expect(calls).toContain('groups.updateAnonymousMode');
  });
});

describe('domains/groups feed and scheduling', () => {
  it('parses Relay streamed frames strictly, deduplicates stories, and rejects invalid cursors or root mismatches', () => {
    const page = parseGroupFeedPage(
      [
        {
          data: {
            node: {
              id: '555001',
              group_feed: {
                edges: [
                  { node: { __typename: 'Story', post_id: '9001', text: 'first' } },
                  { node: { __typename: 'GroupMallHeader', post_id: '9999' } },
                  { node: { __typename: 'Story', post_id: '0' } },
                ],
              },
            },
          },
        },
        {
          path: ['node', 'group_feed', 'edges', 1, 'node'],
          data: { __typename: 'Story', post_id: '9001', text: 'updated' },
        },
        {
          path: ['node', 'group_feed', 'edges', 2, 'node'],
          data: { __typename: 'Story', post_id: '9002' },
        },
        {
          path: ['node', 'group_feed'],
          data: { page_info: { has_next_page: true, end_cursor: 'cur-2' } },
        },
      ],
      '555001',
    );
    expect(page.items.map((p) => p['post_id'])).toEqual(['9001', '9002']);
    expect(page.items[0]?.['text']).toBe('updated');
    expect(page.hasNextPage).toBe(true);
    expect(page.endCursor).toBe('cur-2');

    expect(() =>
      parseGroupFeedPage({ data: { node: { id: '999999', group_feed: { edges: [] } } } }, '555001'),
    ).toThrow(MetaGraphError);

    expect(() =>
      parseGroupFeedPage(
        {
          data: {
            node: {
              id: '555001',
              group_feed: { edges: [], page_info: { has_next_page: true, end_cursor: '   ' } },
            },
          },
        },
        '555001',
      ),
    ).toThrow(MetaGraphError);

    expect(() =>
      parseGroupFeedPage(
        {
          data: {
            node: {
              id: '555001',
              group_feed: { edges: [], page_info: { has_next_page: 'yes' } },
            },
          },
        },
        '555001',
      ),
    ).toThrow(MetaGraphError);
  });

  it('paginates group feed with single page-1 invalid_cursor reset and enforces 100-page cap', async () => {
    let feedCalls = 0;
    const { ctx } = await createGroupsTestContext((req) => {
      if (req.operationKey !== 'groups.listFeed') return { data: {} };
      feedCalls += 1;
      const cursor = req.variables['cursor'];
      if (cursor === 'stale-cursor') {
        return {
          errors: [{ code: 1675011, message: 'Invalid cursor', path: ['node', 'group_feed'] }],
          data: { node: { id: '555001', group_feed: null } },
        };
      }
      if (cursor === null) {
        return {
          data: {
            node: {
              id: '555001',
              group_feed: {
                edges: [{ node: { __typename: 'Story', post_id: '9101' } }],
                page_info: { has_next_page: true, end_cursor: 'page-2' },
              },
            },
          },
        };
      }
      return {
        data: {
          node: {
            id: '555001',
            group_feed: {
              edges: [{ node: { __typename: 'Story', post_id: '9102' } }],
              page_info: { has_next_page: false, end_cursor: null },
            },
          },
        },
      };
    });

    const resetResult = await listGroupFeed(ctx, '555001', { cursor: 'stale-cursor' });
    expect(feedCalls).toBe(3);
    expect(resetResult.pagesFetched).toBe(2);
    expect(resetResult.items.map((item) => item['post_id'])).toEqual(['9101', '9102']);

    let capCount = 0;
    const { ctx: capCtx } = await createGroupsTestContext(() => {
      capCount += 1;
      return {
        data: {
          node: {
            id: '555001',
            group_feed: {
              edges: [{ node: { __typename: 'Story', post_id: String(10_000 + capCount) } }],
              page_info: { has_next_page: true, end_cursor: `c-${capCount}` },
            },
          },
        },
      };
    });
    const capped = await listGroupFeed(capCtx, '555001', { maxPages: 250 });
    expect(capped.pagesFetched).toBe(100);
    expect(capped.items).toHaveLength(100);
    expect(capped.hasMore).toBe(true);
  });

  it('lists cross-group feed, searches scoped group posts, and schedules posts with spintax & media port', async () => {
    const capturedScheduleVars: Record<string, unknown>[] = [];
    const { ctx } = await createGroupsTestContext((req) => {
      switch (req.operationKey) {
        case 'groups.listCrossGroupFeed':
          return {
            data: {
              viewer: {
                groups_tab: {
                  cross_group_feed: {
                    edges: [
                      {
                        cursor: 'cross-1',
                        node: {
                          id: 'story-id-1',
                          post_id: '7701',
                          message: { text: 'Cross post body' },
                          to: { id: '555001', name: 'Engineering Guild' },
                        },
                      },
                    ],
                    page_info: { has_next_page: false, end_cursor: null },
                  },
                },
              },
            },
          };
        case 'groups.searchPosts':
          return {
            data: {
              serpResponse: {
                results: {
                  edges: [
                    {
                      relay_rendering_strategy: {
                        view_model: { click_model: { story: { post_id: '7702', text: 'Found' } } },
                      },
                    },
                  ],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'groups.schedulePost':
          capturedScheduleVars.push(req.variables);
          return {
            data: {
              story_create: {
                story: { post_id: '7703', id: 'story-7703' },
              },
            },
          };
        default:
          return { data: {} };
      }
    });

    const cross = await listCrossGroupFeed(ctx);
    expect(cross.items[0]).toMatchObject({
      id: 'story-id-1',
      postId: '7701',
      text: 'Cross post body',
      group: { id: '555001', name: 'Engineering Guild' },
    });

    const foundPosts = await searchGroupPosts(ctx, '555001', 'release', { recentOnly: true });
    expect(foundPosts.items[0]?.['post_id']).toBe('7702');

    const scheduled = await scheduleGroupPost(ctx, {
      groupId: '555001',
      scheduledPublishTime: 1_800_000_000,
      message: { text: '{Morning|Evening} release notes', spin: { random: () => 0.9 } },
      mediaIds: ['88001'],
      mediaFiles: ['photo.jpg'],
      uploadMedia: async () => [{ photo: { id: '88002' } }],
    });
    expect(scheduled).toMatchObject({
      succeeded: true,
      groupId: '555001',
      postId: '7703',
      scheduledPublishTime: 1_800_000_000,
      message: 'Evening release notes',
    });
    const inputArg = capturedScheduleVars[0]?.['input'];
    expect(inputArg).toMatchObject({
      audience: { to_id: '555001' },
      unpublished_content_data: { scheduled_publish_time: 1_800_000_000, unpublished_content_type: 'SCHEDULED' },
      attachments: [{ photo: { id: '88001' } }, { photo: { id: '88002' } }],
    });

    await expect(
      scheduleGroupPost(ctx, {
        groupId: '555001',
        scheduledPublishTime: 1_800_000_000,
        message: 'Needs upload port',
        mediaFiles: ['photo.jpg'],
      }),
    ).rejects.toMatchObject({ category: 'validation' });
  });
});

describe('domains/groups moderation and facade', () => {
  it('lists and searches pending posts, executes bulk approve/decline, and approves by author with encoded story ID', async () => {
    const captured: Record<string, Record<string, unknown>> = {};
    const { ctx } = await createGroupsTestContext((req) => {
      if (req.operationKey) captured[req.operationKey] = req.variables;
      switch (req.operationKey) {
        case 'groups.listPendingPosts':
          return {
            data: {
              node: {
                pending_posts_section_stories: {
                  edges: [{ node: { id: 'tok-p1', post_id: '7101', actors: [{ id: '9001' }] } }],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'groups.searchPendingPosts':
          return {
            data: {
              group: {
                pending_posts_search: {
                  edges: [{ node: { id: 'tok-p2', post_id: '7102', actors: [{ id: '9002' }] } }],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'groups.bulkApprovePendingPosts':
        case 'groups.bulkDeclinePendingPosts':
          return { data: { group_bulk_action_pending_post: { group: { id: '555001' } } } };
        case 'groups.approvePostByAuthor':
          return { data: { group_approve_pending_post: { group: { id: '555001' } } } };
        case 'groups.approveParticipant':
          return { data: { forum_moderate_pending_member_request: { group: { id: '555001' } } } };
        case 'groups.declinePendingMember':
          return { data: { group_decline_pending_member: { group: { id: '555001' } } } };
        case 'groups.approveAllPendingMembers':
          return { data: { group_approve_all_pending_members: { group: { id: '555001' } } } };
        case 'groups.inviteRole':
          return { data: { group_add_admin: { group: { id: '555001' } } } };
        case 'groups.acceptRoleInvite':
          return { data: { group_accept_admin_invite: { group: { id: '555001' } } } };
        default:
          return { data: {} };
      }
    });

    const api = new GroupApi(ctx);
    expect((await api.scanPendingPosts('555001')).items[0]).toMatchObject({
      id: 'tok-p1',
      postId: '7101',
      authorId: '9001',
    });
    expect((await listPendingGroupPosts(ctx, '555001', { authorId: '9002' })).items[0]?.postId).toBe('7102');

    const expectedEncoded = Buffer.from('S:_I9001:VK:7101', 'utf8').toString('base64');
    const singleApproved = await approvePendingPost(ctx, '555001', { postId: '7101', authorId: '9001' });
    expect(singleApproved.succeeded).toBe(true);
    expect(singleApproved.targetIds).toEqual([expectedEncoded]);

    const bulkApproved = await approvePendingPosts(ctx, '555001', ['tok-p1']);
    expect(bulkApproved.succeeded).toBe(true);

    const declined = await declinePendingPosts(ctx, '555001', [{ postId: '7102', authorId: '9002' }]);
    expect(declined.succeeded).toBe(true);

    const byAuthor = await approvePostByAuthor(ctx, {
      groupId: '555001',
      postId: '7101',
      authorId: '9001',
      trustAuthor: true,
    });
    expect(byAuthor.succeeded).toBe(true);
    expect(captured['groups.approvePostByAuthor']?.['input']).toMatchObject({
      story_id: expectedEncoded,
      trust_author: true,
    });

    expect((await approveParticipant(ctx, '555001', '9003')).succeeded).toBe(true);
    expect((await declinePendingMember(ctx, '555001', '9004')).succeeded).toBe(true);
    expect((await approveAllPendingMembers(ctx, '555001', 'Alice')).succeeded).toBe(true);

    expect((await inviteGroupAdmin(ctx, '555001', '9005')).succeeded).toBe(true);
    expect(captured['groups.inviteRole']?.['input']).toMatchObject({ admin_type: 'admin', user_id: '9005' });

    expect((await inviteGroupModerator(ctx, '555001', '9006')).succeeded).toBe(true);
    expect(captured['groups.inviteRole']?.['input']).toMatchObject({ admin_type: 'moderator', user_id: '9006' });

    expect((await acceptGroupRoleInvite(ctx, '555001', 'ADMIN')).succeeded).toBe(true);
    await expect(approvePendingPosts(ctx, '555001', [])).rejects.toMatchObject({ category: 'validation' });
  });
});

describe('domains/groups edge cases', () => {
  it('handles partial getGroupInfo fallback while rethrowing checkpoint errors', async () => {
    const { ctx: partialCtx } = await createGroupsTestContext((req) => {
      if (req.operationKey === 'groups.getBasicInfo') {
        return { data: { group: { id: '555001', name: 'Partial Guild', viewer_join_state: 'MEMBER' } } };
      }
      return { errors: [{ code: 100, message: 'About temporarily unavailable' }], data: null };
    });
    const partial = await getGroupInfo(partialCtx, '555001', 'ALL');
    expect(partial).toMatchObject({ id: '555001', name: 'Partial Guild', completeness: 'partial' });

    const { ctx: checkpointCtx } = await createGroupsTestContext(() => ({
      errors: [{ code: 2136001, message: 'Verification required' }],
      data: null,
    }));
    await expect(getGroupInfo(checkpointCtx, '555001', 'ALL')).rejects.toMatchObject({ category: 'checkpoint' });
  });

  it('does not reset invalid_cursor on page 2 and validates empty updateSettings', async () => {
    let pageCalls = 0;
    const { ctx } = await createGroupsTestContext((req) => {
      pageCalls += 1;
      if (req.variables['cursor'] === null) {
        return {
          data: {
            node: {
              id: '555001',
              group_feed: {
                edges: [{ node: { __typename: 'Story', post_id: '9201' } }],
                page_info: { has_next_page: true, end_cursor: 'page-2-bad' },
              },
            },
          },
        };
      }
      return {
        errors: [{ code: 1675011, message: 'Expired cursor on page 2', path: ['node', 'group_feed'] }],
        data: { node: { id: '555001', group_feed: null } },
      };
    });

    await expect(listGroupFeed(ctx, '555001')).rejects.toMatchObject({ category: 'invalid_cursor' });
    expect(pageCalls).toBe(2);
    await expect(updateSettings(ctx, { groupId: '555001' })).rejects.toMatchObject({ category: 'validation' });
  });

  it('resolves vanity slugs and URLs to numeric group ID during joinGroup and rejects post-mutation mismatch', async () => {
    const capturedJoinVars: Record<string, unknown>[] = [];
    const { ctx } = await createGroupsTestContext((req) => {
      if (req.operationKey === 'groups.getBasicInfo') {
        return { data: { group: { id: '555001', viewer_join_state: 'CAN_JOIN' } } };
      }
      if (req.operationKey === 'groups.join') {
        capturedJoinVars.push(req.variables);
        return { data: { group_request_to_join: { group: { id: '555001', viewer_join_state: 'MEMBER' } } } };
      }
      return { data: {} };
    });

    const slugRes = await joinGroup(ctx, 'https://web.example.invalid/groups/tech.community_01-dev');
    expect(slugRes).toMatchObject({ groupId: '555001', joined: true, alreadyHandled: false, state: 'MEMBER' });
    expect(capturedJoinVars[0]?.['groupID']).toBe('555001');
    expect(capturedJoinVars[0]?.['input']).toMatchObject({ group_id: '555001' });

    const { ctx: postMismatchCtx } = await createGroupsTestContext((req) => {
      if (req.operationKey === 'groups.getBasicInfo') {
        return { data: { group: { id: '555001', viewer_join_state: 'CAN_JOIN' } } };
      }
      return { data: { group_request_to_join: { group: { id: '999888', viewer_join_state: 'MEMBER' } } } };
    });
    await expect(joinGroup(postMismatchCtx, 'tech.community_01-dev')).rejects.toMatchObject({ category: 'upstream' });
  });

  it('caps author-filtered listPendingGroupPosts to a single page and keeps cross-page cross-group IDs unique', async () => {
    let pendingSearchCalls = 0;
    const { ctx: pendingCtx } = await createGroupsTestContext((req) => {
      if (req.operationKey === 'groups.searchPendingPosts') {
        pendingSearchCalls += 1;
        return {
          data: {
            group: {
              pending_posts_search: {
                edges: [{ node: { id: 'tok-a1', post_id: '7201', actors: [{ id: '9002' }] } }],
                page_info: { has_next_page: true, end_cursor: 'cur-2' },
              },
            },
          },
        };
      }
      return { data: {} };
    });

    const pendingPage = await listPendingGroupPosts(pendingCtx, '555001', { authorId: '9002' });
    expect(pendingSearchCalls).toBe(1);
    expect(pendingPage.items.map((item) => item.id)).toEqual(['tok-a1']);
    expect(pendingPage.hasMore).toBe(true);
    expect(pendingPage.nextCursor).toBe('cur-2');

    const { ctx: crossCtx } = await createGroupsTestContext((req) => {
      if (req.operationKey !== 'groups.listCrossGroupFeed') return { data: {} };
      if (req.variables['cursor'] === null) {
        return {
          data: {
            viewer: {
              groups_tab: {
                cross_group_feed: {
                  edges: [{ node: { message: { text: 'Page 1 item' } } }],
                  page_info: { has_next_page: true, end_cursor: 'cross-p2' },
                },
              },
            },
          },
        };
      }
      return {
        data: {
          viewer: {
            groups_tab: {
              cross_group_feed: {
                edges: [{ node: { message: { text: 'Page 2 item' } } }],
                page_info: { has_next_page: false, end_cursor: null },
              },
            },
          },
        },
      };
    });

    const crossPages = await listCrossGroupFeed(crossCtx);
    expect(crossPages.pagesFetched).toBe(2);
    expect(crossPages.items.map((item) => item.id)).toEqual(['cross-0', 'cross-1']);
    expect(crossPages.items.map((item) => item.text)).toEqual(['Page 1 item', 'Page 2 item']);
  });
});
