import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type { GraphRequest, TransportAdapter } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import type { DomainContext } from '../../src/domains/_shared/context.js';
import { encodeApprovalTargetId, encodeFeedbackId } from '../../src/domains/_shared/feedback.js';
import { ReactionApi, ShareApi, StoryApi } from '../../src/api/social.api.js';
import {
  listReactions,
  listReshares,
  markStorySeen,
  REACTION_TYPE_IDS,
  reactToComment,
  reactToPost,
  reactToReel,
  reactToStory,
  replyToStory,
  scrapeShareLink,
  shareToGroup,
  shareToStory,
  shareToWall,
  STORY_REACTION_EMOJIS,
  updateStoryPrivacy,
} from '../../src/domains/interactions/index.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { FlagPresetMap, OperationSpec } from '../../src/registry/types.js';
import { validateManifestDocument, validatePresetDocument, validateRegistryBundle } from '../../src/registry/validator.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const USER_COOKIE = DEFAULT_WIRE_PROFILE.cookies.userId;

async function createInteractionsContext(send: TransportAdapter['send']): Promise<{
  readonly ctx: DomainContext;
  readonly requests: GraphRequest[];
}> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const presets: FlagPresetMap = validatePresetDocument(presetsRaw);
  const manifestRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/interactions.json'), 'utf8'),
  );
  const manifest = validateManifestDocument(manifestRaw, new Set(Object.keys(presets)));
  const operations: Record<string, OperationSpec> = { ...manifest.operations };
  const registry = await OperationRegistry.create({ bundled: { presets, operations } });
  const session = new SessionStore({
    cookies: `${USER_COOKIE}=10001; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
    fetcher: async () => ({ tokens: { csrfToken: 'CSRF_TOK', lsdToken: 'LSD_TOK' } }),
  });
  const requests: GraphRequest[] = [];
  const httpTransport: TransportAdapter = {
    name: 'http',
    send: vi.fn(async (req, ctx, signal) => {
      requests.push(req);
      return send(req, ctx, signal);
    }),
  };
  const executor = new GraphExecutor({ registry, session, httpTransport });
  return { ctx: { executor, session, profile: DEFAULT_WIRE_PROFILE }, requests };
}

describe('domains/interactions/reactions', () => {
  it('exposes canonical REACTION_TYPE_IDS and resolves aliases and random reactions cleanly', async () => {
    expect(REACTION_TYPE_IDS).toEqual({
      like: '1635855486666999',
      love: '1678524932434102',
      wow: '478547315650144',
      haha: '115940658764963',
      sorry: '908563459236466',
      anger: '444813342392137',
      support: '613557422527858',
    });

    const { ctx, requests } = await createInteractionsContext(async () => ({
      status: 200,
      body: { data: { feedback_react: { feedback: { id: encodeFeedbackId('5001'), reaction_count: { count: 42 } } } } },
    }));

    const postRes = await reactToPost(ctx, { targetId: '5001', reaction: 'sad' });
    expect(postRes.reactionType).toBe('sorry');
    expect(postRes.reactionId).toBe(REACTION_TYPE_IDS.sorry);
    expect(postRes.reactionCount).toBe(42);
    expect(postRes.feedbackId).toBe(encodeFeedbackId('5001'));
    expect(requests[0]?.operationKey).toBe('interactions.reactFeedback');

    const commentRes = await reactToComment(ctx, {
      postId: '5001',
      commentId: '888',
      reaction: 'care',
    });
    expect(commentRes.reactionType).toBe('support');
    expect(commentRes.feedbackId).toBe(encodeFeedbackId('5001_888'));

    const reelRes = await reactToReel(ctx, {
      reelId: '991122',
      reaction: 'random',
      random: () => 0.15,
      encryptedTracking: 'enc-trk',
    });
    expect(reelRes.reactionType).toBe('love');
    expect(requests[2]?.operationKey).toBe('interactions.reactReel');
    const reelInput = requests[2]?.variables['input'] as Record<string, unknown>;
    expect(reelInput['reels_vdd_ui_interaction_source']).toBe('REACT_BUTTON');
    expect(reelInput['tracking']).toEqual(['enc-trk']);

    await expect(
      reactToPost(ctx, { targetId: '   ', reaction: 'like' }),
    ).rejects.toBeInstanceOf(MetaGraphError);
  });

  it('paginates and deduplicates listReactions with optional reactionType filter', async () => {
    const { ctx, requests } = await createInteractionsContext(async (req) => {
      const cursor = req.variables['cursor'];
      if (cursor === null || cursor === undefined) {
        return {
          status: 200,
          body: {
            data: {
              node: {
                reactors: {
                  edges: [
                    { node: { id: 'u1', name: 'Alice', profile_picture: { uri: 'https://img.example/1.jpg' } } },
                    { node: { id: 'u2', name: 'Bob' } },
                  ],
                  page_info: { has_next_page: true, end_cursor: 'r-cur-1' },
                },
              },
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          data: {
            node: {
              reactors: {
                edges: [
                  { node: { id: 'u2', name: 'Bob' } },
                  { node: { id: 'u3', name: 'Carol' } },
                ],
                page_info: { has_next_page: false, end_cursor: null },
              },
            },
          },
        },
      };
    });

    const list = await listReactions(ctx, { targetId: '777', reactionType: 'haha' });
    expect(list.feedbackId).toBe(encodeFeedbackId('777'));
    expect(list.pagesFetched).toBe(2);
    expect(list.items.map((r) => r.id)).toEqual(['u1', 'u2', 'u3']);
    expect(list.items[0]?.profilePictureUrl).toBe('https://img.example/1.jpg');
    expect(requests[0]?.variables['reactionID']).toBe(REACTION_TYPE_IDS.haha);
    expect(requests[1]?.variables['cursor']).toBe('r-cur-1');
  });
});

describe('domains/interactions/shares', () => {
  it('shares to wall, group (with rich-text composed_text), and story (photo vs post target encoding)', async () => {
    const { ctx, requests } = await createInteractionsContext(async (req) => {
      if (req.operationKey === 'interactions.shareStory') {
        return {
          status: 200,
          body: {
            data: {
              story_create: {
                viewer: { actor: { unified_stories_buckets: { edges: [{ node: { id: 'bucket-1' } }] } } },
              },
            },
          },
        };
      }
      return {
        status: 200,
        body: { data: { story_create: { story_id: 's-101', post_id: 'p-101', story: { id: 's-101' } } } },
      };
    });

    const wall = await shareToWall(ctx, {
      postId: '123456',
      message: '{Check|Read} this out',
      spin: { index: 0 },
      resolveShareTarget: async () => ({ shareType: '37', encryptedTracking: 'trk-wall' }),
    });
    expect(wall.storyId).toBe('s-101');
    expect(requests[0]?.operationKey).toBe('interactions.shareWall');
    const wallInput = requests[0]?.variables['input'] as Record<string, unknown>;
    expect(wallInput['tracking']).toEqual(['trk-wall', null]);
    const wallAttachment = (wallInput['attachments'] as Array<Record<string, unknown>>)[0];
    expect((wallAttachment?.['link'] as Record<string, unknown>)['share_scrape_data']).toBe(
      JSON.stringify({ share_type: 37, share_params: [123456] }),
    );

    const group = await shareToGroup(ctx, {
      groupId: '888999',
      postId: '123456',
      message: 'Line 1\nLine 2',
      shareType: '22',
    });
    expect(group.storyId).toBe('s-101');
    const groupInput = requests[1]?.variables['input'] as Record<string, unknown>;
    expect(groupInput['audience']).toEqual({ to_id: '888999' });
    expect((groupInput['composed_text'] as Record<string, unknown>)['blocks']).toEqual([
      'Line 1',
      'Line 2',
    ]);

    const storyPhoto = await shareToStory(ctx, { ownerId: '10001', postId: '90009', isPhoto: true });
    expect(storyPhoto.clientMutationId).toMatch(/^[0-9a-f-]{36}$/i);
    const storyPhotoInput = requests[2]?.variables['input'] as Record<string, unknown>;
    const storyLink = ((storyPhotoInput['attachments'] as Array<Record<string, unknown>>)[0]?.['link'] as Record<string, unknown>);
    expect(storyLink['internal_linkable_id']).toBe(encodeApprovalTargetId('10001', '90009'));

    await shareToStory(ctx, { ownerId: '10001', postId: '90009', isPhoto: false });
    const storyPostInput = requests[3]?.variables['input'] as Record<string, unknown>;
    const storyPostLink = ((storyPostInput['attachments'] as Array<Record<string, unknown>>)[0]?.['link'] as Record<string, unknown>);
    expect(storyPostLink['internal_linkable_id']).toBe(
      Buffer.from('S:_I10001:90009:90009', 'utf8').toString('base64'),
    );
  });

  it('paginates listReshares with deduplication and scrapes share link preview metadata', async () => {
    const { ctx, requests } = await createInteractionsContext(async (req) => {
      if (req.operationKey === 'interactions.scrapeShareLink') {
        return { status: 200, body: { data: { link_preview: { share_scrape_data: '{"share_type":11}' } } } };
      }
      const cursor = req.variables['cursor'];
      if (cursor === null || cursor === undefined) {
        return {
          status: 200,
          body: {
            data: {
              node: {
                reshares: {
                  edges: [
                    { node: { id: 'sh-1', post_id: '701', url: 'https://web.example.invalid/701', creation_time: 1700000010 } },
                  ],
                  page_info: { has_next_page: true, end_cursor: 's-cur-1' },
                },
              },
            },
          },
        };
      }
      return {
        status: 200,
        body: {
          data: {
            node: {
              reshares: {
                edges: [
                  { node: { id: 'sh-1', post_id: '701' } },
                  { node: { id: 'sh-2', post_id: '702', message: { text: 'Shared!' } } },
                ],
                page_info: { has_next_page: false, end_cursor: null },
              },
            },
          },
        },
      };
    });

    const reshares = await listReshares(ctx, { postId: '665544' });
    expect(reshares.feedbackId).toBe(encodeFeedbackId('665544'));
    expect(reshares.items.map((item) => item.id)).toEqual(['sh-1', 'sh-2']);
    expect(reshares.items[1]?.messageText).toBe('Shared!');

    const scraped = await scrapeShareLink(ctx, 'https://web.example.invalid/article');
    expect(scraped).toBe('{"share_type":11}');
    expect(requests[2]?.operationKey).toBe('interactions.scrapeShareLink');
    await expect(scrapeShareLink(ctx, 'ftp://invalid.example')).rejects.toBeInstanceOf(MetaGraphError);
  });
});

describe('domains/interactions/stories', () => {
  it('replies to stories, reacts with emoji mapping/aliases, marks stories seen, updates privacy, and exposes bound domain', async () => {
    const { ctx, requests } = await createInteractionsContext(async (req) => {
      if (req.operationKey === 'interactions.seenStory') {
        return {
          status: 200,
          body: { data: { direct_message_thread_update_seen_state: { story: { id: 'st-1' } } } },
        };
      }
      if (req.operationKey === 'interactions.replyStory') {
        return { status: 200, body: { data: { direct_message_reply: { story: { id: 'st-1' } } } } };
      }
      return { status: 200, body: { data: { story_privacy_update: { ok: true } } } };
    });

    const replyRes = await replyToStory(ctx, {
      storyId: 'st-1',
      message: '{Awesome|Cool} story!',
      spin: { index: 1 },
    });
    expect(replyRes.storyId).toBe('st-1');
    const replyInput = requests[0]?.variables['input'] as Record<string, unknown>;
    expect(replyInput['story_reply_type']).toBe('TEXT');
    expect(replyInput['message']).toBe('Cool story!');

    const reactRes = await reactToStory(ctx, { storyId: 'st-1', reaction: 'angry' });
    expect(reactRes.storyId).toBe('st-1');
    const reactInput = requests[1]?.variables['input'] as Record<string, unknown>;
    expect(reactInput['story_reply_type']).toBe('LIGHT_WEIGHT');
    expect(reactInput['message']).toBe(STORY_REACTION_EMOJIS.anger);
    expect(reactInput['lightweight_reaction_actions']).toEqual({
      offsets: [0],
      reaction: STORY_REACTION_EMOJIS.anger,
    });

    const seenRes = await markStorySeen(ctx, { bucketId: 'b-1', storyId: 'st-1' });
    expect(seenRes.storyId).toBe('st-1');
    expect(requests[2]?.operationKey).toBe('interactions.seenStory');
    expect((requests[2]?.variables['input'] as Record<string, unknown>)['bucket_id']).toBe('b-1');

    const privacyRes = await updateStoryPrivacy(ctx, {
      audienceMode: 'CUSTOM',
      customParticipantIds: ['10002', '10003'],
    });
    expect(privacyRes.clientMutationId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(requests[3]?.operationKey).toBe('interactions.changeStoryPrivacy');
    expect(requests[4]?.operationKey).toBe('interactions.setStoryCustomParticipants');
    expect((requests[4]?.variables['input'] as Record<string, unknown>)['custom_participants']).toEqual([
      '10002',
      '10003',
    ]);

    const beforePrivacyCount = requests.length;
    await expect(
      updateStoryPrivacy(ctx, { audienceMode: 'CUSTOM', customParticipantIds: ['10002', 'bad-id'] }),
    ).rejects.toBeInstanceOf(MetaGraphError);
    expect(requests.length).toBe(beforePrivacyCount);

    const reactionApi = new ReactionApi(ctx);
    const shareApi = new ShareApi(ctx);
    const storyApi = new StoryApi(ctx);
    expect(typeof reactionApi.reactPost).toBe('function');
    expect(typeof reactionApi.reactComment).toBe('function');
    expect(typeof reactionApi.reactReel).toBe('function');
    expect(typeof reactionApi.scanReactions).toBe('function');
    expect(typeof shareApi.shareWall).toBe('function');
    expect(typeof shareApi.shareGroup).toBe('function');
    expect(typeof shareApi.shareStory).toBe('function');
    expect(typeof shareApi.scanShares).toBe('function');
    expect(typeof shareApi.scrapeShareLink).toBe('function');
    expect(typeof storyApi.replyStory).toBe('function');
    expect(typeof storyApi.reactStory).toBe('function');
    expect(typeof storyApi.increaseStoryView).toBe('function');
    expect(typeof storyApi.updateStoryPrivacy).toBe('function');

    await expect(
      reactToStory(ctx, { storyId: 'st-1', reaction: 'invalid' }),
    ).rejects.toBeInstanceOf(MetaGraphError);

    const ac = new AbortController();
    ac.abort();
    await expect(listReshares(ctx, { postId: '5001' }, { signal: ac.signal })).rejects.toMatchObject({
      category: 'aborted',
    });

    const presetsRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
    );
    const manifestRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/web/interactions.json'), 'utf8'),
    );
    const presets = validatePresetDocument(presetsRaw);
    const manifest = validateManifestDocument(manifestRaw, new Set(Object.keys(presets)));
    expect(validateRegistryBundle({ presets, operations: manifest.operations })).toEqual([]);
  });
});
