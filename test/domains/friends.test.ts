import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type { TransportAdapter, GraphRequest } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import type { DomainContext } from '../../src/domains/_shared/context.js';
import { FriendApi } from '../../src/api/social.api.js';
import {
  acceptRequest,
  listBirthdaysToday,
  listFriends,
  listPendingRequests,
  listSuggestions,
  postBirthdayWish,
  searchFriendsByName,
  sendRequest,
  unfollow,
  unfriend,
} from '../../src/domains/friends/index.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import { validateManifestDocument, validatePresetDocument } from '../../src/registry/validator.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

async function buildFriendsRegistry(): Promise<OperationRegistry> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const friendsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/friends.json'), 'utf8'),
  );
  const presets = validatePresetDocument(presetsRaw);
  const manifest = validateManifestDocument(friendsRaw, new Set(Object.keys(presets)));
  return OperationRegistry.create({ bundled: { presets, operations: manifest.operations } });
}

async function createFriendsTestContext(
  handler: (req: GraphRequest) => unknown,
  actorId = '10001',
): Promise<{ readonly ctx: DomainContext; readonly requests: GraphRequest[]; readonly registry: OperationRegistry }> {
  const registry = await buildFriendsRegistry();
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

function readVars(req: GraphRequest): Record<string, unknown> {
  return req.variables;
}

describe('domains/friends list queries', () => {
  it('lists friends with cursor pagination and deduplication', async () => {
    const { ctx, registry } = await createFriendsTestContext((req) => {
      if (req.operationKey === 'friends.listAll') {
        const vars = readVars(req);
        if (vars['cursor'] === null) {
          return {
            data: {
              viewer: {
                all_friends: {
                  edges: [
                    { node: { id: '20001', name: 'Alice', url: 'https://web.example.invalid/20001' } },
                    { node: { id: '20002', name: 'Bob' } },
                  ],
                  page_info: { has_next_page: true, end_cursor: 'cursor-page-2' },
                },
              },
            },
          };
        }
        return {
          data: {
            viewer: {
              all_friends: {
                edges: [
                  { node: { id: '20002', name: 'Bob Duplicate' } },
                  { node: { id: '20003', name: 'Carol' } },
                ],
                page_info: { has_next_page: false, end_cursor: null },
              },
            },
          },
        };
      }
      return { data: {} };
    });

    expect(registry.resolve('friends.listAll').docId).toBe('1000000000004101');
    const result = await listFriends(ctx);
    expect(result.pagesFetched).toBe(2);
    expect(result.items.map((item) => item.id)).toEqual(['20001', '20002', '20003']);
    expect(result.items[0]?.url).toBe('https://web.example.invalid/20001');
  });

  it('searches friends by name, pending requests, suggestions, and today birthdays', async () => {
    const { ctx, requests } = await createFriendsTestContext((req) => {
      switch (req.operationKey) {
        case 'friends.searchByName':
          return {
            data: {
              serpResponse: {
                results: {
                  edges: [
                    {
                      relay_rendering_strategy: {
                        view_model: {
                          loggedProfile: { id: '30001', name: 'David Search' },
                        },
                      },
                    },
                  ],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'friends.listPending':
          return {
            data: {
              viewer: {
                friending_possibilities: {
                  edges: [
                    {
                      node: {
                        id: '40001',
                        name: 'Eve Requester',
                        friendship_status: 'INCOMING_REQUEST',
                        social_context: { text: '3 mutual friends' },
                      },
                    },
                  ],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'friends.listSuggestions':
          return {
            data: {
              viewer: {
                people_you_may_know: {
                  edges: [
                    { node: { id: '50001', name: 'Frank Suggested', social_context: { text: '5 mutual friends' } } },
                  ],
                  page_info: { has_next_page: false, end_cursor: null },
                },
              },
            },
          };
        case 'friends.listBirthdays':
          return {
            data: {
              viewer: {
                todays_birthdays: {
                  edges: [
                    { node: { id: '60001', name: 'Grace Birthday', birthday_text: 'Today' } },
                    { node: { id: '60001', name: 'Grace Duplicate' } },
                  ],
                },
              },
            },
          };
        default:
          return { data: {} };
      }
    });

    const searched = await searchFriendsByName(ctx, 'David');
    expect(searched.items).toHaveLength(1);
    expect(searched.items[0]?.id).toBe('30001');

    const pending = await listPendingRequests(ctx);
    expect(pending.items[0]).toMatchObject({
      id: '40001',
      name: 'Eve Requester',
      friendshipStatus: 'INCOMING_REQUEST',
      socialContext: '3 mutual friends',
    });

    const suggestions = await listSuggestions(ctx);
    expect(suggestions.items[0]?.id).toBe('50001');

    const birthdays = await listBirthdaysToday(ctx);
    expect(birthdays).toHaveLength(1);
    expect(birthdays[0]?.id).toBe('60001');

    await expect(searchFriendsByName(ctx, '   ')).rejects.toMatchObject({ category: 'validation' });
    expect(requests.map((r) => r.operationKey)).toEqual([
      'friends.searchByName',
      'friends.listPending',
      'friends.listSuggestions',
      'friends.listBirthdays',
    ]);
  });
});

describe('domains/friends actions and facade', () => {
  it('validates target IDs and messages upfront before sending mutations', async () => {
    const { ctx, requests } = await createFriendsTestContext(() => ({ data: {} }));
    await expect(sendRequest(ctx, 'bad-id')).rejects.toBeInstanceOf(MetaGraphError);
    await expect(acceptRequest(ctx, '0')).rejects.toMatchObject({ category: 'validation' });
    await expect(unfriend(ctx, '')).rejects.toMatchObject({ category: 'validation' });
    await expect(unfollow(ctx, 'abc')).rejects.toMatchObject({ category: 'validation' });
    await expect(
      postBirthdayWish(ctx, { targetUserId: '70001', message: '   ' }),
    ).rejects.toMatchObject({ category: 'validation' });
    expect(requests).toHaveLength(0);
  });

  it('executes single-path sendRequest, acceptRequest, unfriend, unfollow, and spun postBirthdayWish', async () => {
    const capturedBodies: Record<string, Record<string, unknown>> = {};
    const { ctx } = await createFriendsTestContext((req) => {
      if (req.operationKey) capturedBodies[req.operationKey] = readVars(req);
      switch (req.operationKey) {
        case 'friends.sendRequest':
          return {
            data: {
              friend_request_send: {
                friend_requestees: [{ id: '70001', friendship_status: 'OUTGOING_REQUEST' }],
              },
            },
          };
        case 'friends.acceptRequest':
          return {
            data: {
              friend_request_accept: {
                friend_requester: { id: '70002', friendship_status: 'ARE_FRIENDS' },
              },
            },
          };
        case 'friends.unfriend':
          return {
            data: {
              friend_remove: {
                unfriended_person: { id: '70003', friendship_status: 'CAN_REQUEST' },
              },
            },
          };
        case 'friends.unfollow':
          return {
            data: {
              actor_unsubscribe: {
                unsubscribee: { id: '70004', subscribe_status: 'CAN_SUBSCRIBE' },
              },
            },
          };
        case 'friends.postBirthdayWish':
          return {
            data: {
              story_create: {
                story: { id: 'story-9001' },
              },
            },
          };
        default:
          return { data: {} };
      }
    });

    const api = new FriendApi(ctx);

    const sent = await api.addFriend('70001');
    expect(sent).toMatchObject({ succeeded: true, targetUserId: '70001', friendshipStatus: 'OUTGOING_REQUEST' });
    expect(capturedBodies['friends.sendRequest']?.['input']).toMatchObject({
      friend_requestee_ids: ['70001'],
      friending_channel: 'PROFILE_BUTTON',
      actor_id: '10001',
    });

    const accepted = await api.acceptFriendRequest('70002');
    expect(accepted).toMatchObject({ succeeded: true, targetUserId: '70002', friendshipStatus: 'ARE_FRIENDS' });

    const unfriended = await api.unfriend('70003');
    expect(unfriended).toMatchObject({ succeeded: true, targetUserId: '70003', friendshipStatus: 'CAN_REQUEST' });

    const unfollowed = await api.unfollowFriend('70004');
    expect(unfollowed).toMatchObject({ succeeded: true, targetUserId: '70004' });

    const wish = await api.sendBirthdayWish({
      targetUserId: '70005',
      message: '{Happy|Great} birthday!',
      spin: { random: () => 0.9 },
    });
    expect(wish).toMatchObject({
      succeeded: true,
      targetUserId: '70005',
      storyId: 'story-9001',
      message: 'Great birthday!',
    });

    const literalWish = await api.sendBirthdayWish({
      targetUserId: '70005',
      message: '{Keep|Literal} wish',
      spin: false,
    });
    expect(literalWish.message).toBe('{Keep|Literal} wish');
  });

  it('reports succeeded=false when server payload omits expected confirmation object', async () => {
    const { ctx } = await createFriendsTestContext(() => ({
      data: { friend_request_send: { friend_requestees: [] } },
    }));
    const res = await sendRequest(ctx, '70009');
    expect(res.succeeded).toBe(false);
  });

  it('rejects empty {} confirmation objects and mismatched target IDs', async () => {
    const { ctx: emptyObjCtx } = await createFriendsTestContext(() => ({
      data: { friend_request_send: { friend_requestees: [{}] } },
    }));
    expect((await sendRequest(emptyObjCtx, '70010')).succeeded).toBe(false);

    const { ctx: mismatchCtx } = await createFriendsTestContext(() => ({
      data: { friend_request_accept: { friend_requester: { id: '99999', friendship_status: 'ARE_FRIENDS' } } },
    }));
    expect((await acceptRequest(mismatchCtx, '70011')).succeeded).toBe(false);
  });
});
