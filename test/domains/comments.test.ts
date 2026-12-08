import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import { SessionStore } from '../../src/core/session/session-store.js';
import type { GraphRequest, PageDriver, TransportAdapter } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import type { DomainContext } from '../../src/domains/_shared/context.js';
import { encodeFeedbackId } from '../../src/domains/_shared/feedback.js';
import { CommentApi } from '../../src/api/content.api.js';
import {
  commentAnonymous,
  commentLivestream,
  createComment,
  isCurrentCommentTargetUrl,
  listComments,
  pinLivestreamComment,
  publishVideoComment,
  replyComment,
} from '../../src/domains/comments/index.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { FlagPresetMap, OperationSpec } from '../../src/registry/types.js';
import { validateManifestDocument, validatePresetDocument, validateRegistryBundle } from '../../src/registry/validator.js';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const USER_COOKIE = DEFAULT_WIRE_PROFILE.cookies.userId;

async function createCommentsContext(send: TransportAdapter['send']): Promise<{
  readonly ctx: DomainContext;
  readonly requests: GraphRequest[];
}> {
  const presetsRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
  );
  const presets: FlagPresetMap = validatePresetDocument(presetsRaw);
  const manifestRaw: unknown = JSON.parse(
    await readFile(join(PACKAGE_ROOT, 'registry/web/comments.json'), 'utf8'),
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

describe('domains/comments/list', () => {
  it('lists comments with paginateCursor, deduplicates across pages, encodes feedback ID, and resets invalid first cursor', async () => {
    const expectedFeedback = encodeFeedbackId('9001');
    const { ctx, requests } = await createCommentsContext(async (req) => {
      const cursor = req.variables['commentsAfterCursor'];
      if (cursor === 'expired-c0') {
        return {
          status: 200,
          body: { data: null, errors: [{ code: 1675011, message: 'Invalid cursor' }] },
        };
      }
      if (cursor === null || cursor === undefined) {
        return {
          status: 200,
          body: {
            data: {
              node: {
                comment_rendering_instance_for_feed_location: {
                  comments: {
                    edges: [
                      {
                        node: {
                          id: 'c-1',
                          legacy_token: '111',
                          body: { text: 'First comment' },
                          author: { id: 'u1', name: 'Alice', is_verified: true },
                          created_time: 1700000001,
                          depth: 0,
                        },
                      },
                      {
                        node: {
                          id: 'c-2',
                          legacy_token: '222',
                          body: { text: 'Second comment' },
                          author: { id: 'u2', name: 'Bob' },
                        },
                      },
                    ],
                    page_info: { has_next_page: true, end_cursor: 'cur-1' },
                  },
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
              comments: {
                edges: [
                  { node: { id: 'c-2', legacy_token: '222', body: { text: 'Duplicate' } } },
                  { node: { id: 'c-3', legacy_token: '333', body: { text: 'Third comment' } } },
                ],
                page_info: { has_next_page: false, end_cursor: null },
              },
            },
          },
        },
      };
    });

    const result = await listComments(ctx, {
      postId: '10001_9001',
      cursor: 'expired-c0',
      maxItems: 5,
    });

    expect(result.feedbackId).toBe(expectedFeedback);
    expect(result.pagesFetched).toBe(2);
    expect(result.hasMore).toBe(false);
    expect(result.items.map((item) => ({ id: item.id, text: item.text, author: item.author?.name }))).toEqual([
      { id: 'c-1', text: 'First comment', author: 'Alice' },
      { id: 'c-2', text: 'Second comment', author: 'Bob' },
      { id: 'c-3', text: 'Third comment', author: undefined },
    ]);
    expect(requests.map((r) => r.operationKey)).toEqual([
      'comments.list',
      'comments.list',
      'comments.list',
    ]);
    expect(requests[0]?.variables['id']).toBe(expectedFeedback);
    expect(requests[1]?.variables['commentsAfterCursor']).toBeNull();
    expect(requests[2]?.variables['commentsAfterCursor']).toBe('cur-1');

    await expect(listComments(ctx, { postId: '   ' })).rejects.toBeInstanceOf(MetaGraphError);
  });

  it('uses comments.listRoot on first page when requested and delegates to optional resolveTarget', async () => {
    const resolvedFeedback = encodeFeedbackId('77777');
    const { ctx, requests } = await createCommentsContext(async () => ({
      status: 200,
      body: {
        data: {
          node: {
            comment_rendering_instance_for_feed_location: {
              comments: {
                edges: [{ node: { id: 'root-1', body: { text: 'Root item' } } }],
                page_info: { has_next_page: false, end_cursor: null },
              },
            },
          },
        },
      },
    }));

    const res = await listComments(ctx, {
      postId: '55555',
      useRootOnFirstPage: true,
      resolveTarget: async () => ({ feedbackId: resolvedFeedback }),
    });

    expect(res.feedbackId).toBe(resolvedFeedback);
    expect(res.items).toHaveLength(1);
    expect(requests[0]?.operationKey).toBe('comments.listRoot');
  });
});

describe('domains/comments/write (createComment & replyComment)', () => {
  it('formats spintax/mentions, attaches photoId/videoId, and validates non-empty payload on createComment', async () => {
    const { ctx, requests } = await createCommentsContext(async () => ({
      status: 200,
      body: {
        data: {
          comment_create: {
            feedback_comment_edge: {
              node: { id: 'comment-node-1', legacy_token: '888111' },
            },
          },
        },
      },
    }));

    const result = await createComment(ctx, {
      postId: '555111',
      message: '{Nice|Great} @[1001] check @https://web.example.invalid/x',
      spin: { index: 1 },
      resolveMentionName: async (id) => (id === '1001' ? 'Alice' : undefined),
      photoId: 'photo-99',
      groupId: '444222',
    });

    expect(result.commentId).toBe('comment-node-1');
    expect(result.legacyId).toBe('888111');
    expect(result.feedbackId).toBe(encodeFeedbackId('555111'));
    expect(result.clientMutationId).toMatch(/^[0-9a-f-]{36}$/i);

    const reqVars = requests[0]?.variables ?? {};
    expect(reqVars['feedLocation']).toBe('GROUP');
    expect(reqVars['groupID']).toBe('444222');
    const input = reqVars['input'] as Record<string, unknown>;
    expect(input['feedback_id']).toBe(encodeFeedbackId('555111'));
    expect(input['actor_id']).toBe('10001');
    expect(input['attachments']).toEqual([{ media: { id: 'photo-99' } }]);
    expect(input['message']).toEqual({
      text: 'Great Alice check https://web.example.invalid/x',
      ranges: [{ entity: { id: '1001' }, offset: 6, length: 5 }],
    });

    await expect(createComment(ctx, { postId: '555111', message: '   ' })).rejects.toBeInstanceOf(
      MetaGraphError,
    );
  });

  it('normalizes replyComment identity from permalink/composite token and rejects parent mismatches', async () => {
    const { ctx, requests } = await createCommentsContext(async () => ({
      status: 200,
      body: {
        data: {
          comment_create: {
            feedback_comment_edge: { node: { id: 'reply-node-1' } },
          },
        },
      },
    }));

    const result = await replyComment(ctx, {
      postId: '',
      commentId: 'https://web.example.invalid/posts/111?comment_id=555&reply_comment_id=777',
      allowedPermalinkHosts: ['web.example.invalid'],
      videoId: 'vid-55',
      message: 'Thanks!',
    });

    expect(result.commentId).toBe('reply-node-1');
    expect(result.feedbackId).toBe(encodeFeedbackId('111_777'));
    const input = requests[0]?.variables['input'] as Record<string, unknown>;
    expect(input['reply_comment_parent_id']).toBe(
      Buffer.from('comment:111_777', 'utf8').toString('base64'),
    );
    expect(input['reply_target_clicked']).toBe(true);
    expect(input['attachments']).toEqual([{ media: { id: 'vid-55' } }]);

    await expect(
      replyComment(ctx, { postId: '111', commentId: '222_555', message: 'Mismatch' }),
    ).rejects.toBeInstanceOf(MetaGraphError);
  });

  it('posts anonymous group comments, livestream comments with auto-pin, pinLivestreamComment, and publishVideoComment', async () => {
    const { ctx, requests } = await createCommentsContext(async (req) => {
      if (req.operationKey === 'comments.createLivestream') {
        return { status: 200, body: { data: { comment_create: { comment: { id: 'live-c-1' } } } } };
      }
      if (req.operationKey === 'comments.pinLivestream') {
        return {
          status: 200,
          body: {
            data: {
              pinned_comment_event_create: {
                pinned_comment_event: { pinned_comment: { id: 'pinned-c-1' } },
              },
            },
          },
        };
      }
      if (req.operationKey === 'comments.publishVideoComment') {
        return { status: 200, body: { data: { video_publish: { id: 'pub-v-1' } } } };
      }
      return {
        status: 200,
        body: { data: { comment_create: { feedback_comment_edge: { node: { id: 'anon-c-1' } } } } },
      };
    });

    const anon = await commentAnonymous(ctx, {
      postId: '888999',
      groupId: '112233',
      anonymousActorId: '998877',
      message: 'Anonymous feedback',
    });
    expect(anon.commentId).toBe('anon-c-1');
    expect(requests[0]?.operationKey).toBe('comments.createAnonymous');
    expect((requests[0]?.variables['input'] as Record<string, unknown>)['actor_id']).toBe('998877');
    expect(requests[0]?.variables['groupID']).toBe('112233');

    const live = await commentLivestream(ctx, {
      livestreamId: '777888',
      message: 'Hello live @[1001]',
      resolveMentionName: () => 'Host',
      pin: true,
    });
    expect(live.commentId).toBe('live-c-1');
    expect(live.pinnedCommentId).toBe('pinned-c-1');
    expect(requests[1]?.operationKey).toBe('comments.createLivestream');
    expect(requests[2]?.operationKey).toBe('comments.pinLivestream');

    const pinOnly = await pinLivestreamComment(ctx, {
      commentId: 'live-c-2',
      videoId: '777888',
      videoTimeOffset: 12,
    });
    expect(pinOnly.commentId).toBe('pinned-c-1');

    const beforeCount = requests.length;
    await expect(
      commentLivestream(ctx, { livestreamId: 'feedback:123', message: 'hi', pin: true }),
    ).rejects.toBeInstanceOf(MetaGraphError);
    expect(requests.length).toBe(beforeCount);

    const videoPub = await publishVideoComment(ctx, { videoId: '666555' });
    expect(videoPub.clientMutationId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(requests[4]?.operationKey).toBe('comments.publishVideoComment');
    const pubInput = requests[4]?.variables['input'] as Record<string, unknown>;
    expect((pubInput['basic_data'] as Record<string, unknown>)['video_id']).toBe('666555');

    const api = new CommentApi(ctx);
    expect(typeof api.scanComments).toBe('function');
    expect(typeof api.commentPost).toBe('function');
    expect(typeof api.replyComment).toBe('function');
    expect(typeof api.commentPostAnonymous).toBe('function');
    expect(typeof api.commentLivestream).toBe('function');
    expect(typeof api.pinCommentLivestream).toBe('function');
    expect(typeof api.commentVideo).toBe('function');

    await expect(
      replyComment(ctx, { postId: '', commentId: '555', message: 'No parent' }),
    ).rejects.toBeInstanceOf(MetaGraphError);

    const ac = new AbortController();
    ac.abort();
    await expect(listComments(ctx, { postId: '555111' }, { signal: ac.signal })).rejects.toMatchObject({
      category: 'aborted',
    });

    const presetsRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/presets/relay-flags.json'), 'utf8'),
    );
    const manifestRaw: unknown = JSON.parse(
      await readFile(join(PACKAGE_ROOT, 'registry/web/comments.json'), 'utf8'),
    );
    const presets = validatePresetDocument(presetsRaw);
    const manifest = validateManifestDocument(manifestRaw, new Set(Object.keys(presets)));
    expect(validateRegistryBundle({ presets, operations: manifest.operations })).toEqual([]);
  });

  it('matches comment target URLs safely, skips redundant navigation, and ignores blank attachmentSources', async () => {
    expect(
      isCurrentCommentTargetUrl(
        'https://web.example.invalid/111222/posts/333444?comment_id=999001',
        { parentId: '333444', commentId: '999001' },
      ),
    ).toBe(true);
    expect(
      isCurrentCommentTargetUrl(
        'https://web.example.invalid/permalink?story_id=333444&reply_comment_id=999002',
        { parentId: '333444', commentId: '999002' },
      ),
    ).toBe(true);
    expect(
      isCurrentCommentTargetUrl(
        'https://web.example.invalid/groups/1/posts/2/?comment_id=7',
        { parentId: '2', commentId: '7', permalink: 'https://web.example.invalid/groups/1/posts/2?comment_id=7' },
      ),
    ).toBe(true);
    expect(
      isCurrentCommentTargetUrl(
        'http://web.example.invalid/333444?comment_id=999001',
        { parentId: '333444', commentId: '999001' },
      ),
    ).toBe(false);
    expect(
      isCurrentCommentTargetUrl(
        'https://evil.example.test/333444?comment_id=999001',
        { parentId: '333444', commentId: '999001' },
      ),
    ).toBe(false);

    const { ctx } = await createCommentsContext(async () => ({
      status: 200,
      body: JSON.stringify({ data: { comment_create: { feedback_comment_edge: { node: { id: 'rep-1' } } } } }),
    }));
    const gotoMock = vi.fn(async () => undefined);
    let currentUrl = 'https://web.example.invalid/333444/?comment_id=999001';
    const page: PageDriver = {
      url: () => currentUrl,
      goto: gotoMock,
      evaluate: async <T>() => ({}) as T,
      cookies: async () => [],
    };
    const uploadAttachment = vi.fn(async () => [{ media: { id: 'should-not-run' } }]);

    await replyComment(
      { ...ctx, page },
      {
        postId: '333444',
        commentId: '999001',
        message: 'already here',
        navigateToTarget: true,
        attachmentSources: ['', '   ', null, undefined],
        uploadAttachment,
      },
    );
    expect(gotoMock).not.toHaveBeenCalled();
    expect(uploadAttachment).not.toHaveBeenCalled();

    currentUrl = 'https://web.example.invalid/other-page';
    await replyComment(
      { ...ctx, page },
      { postId: '333444', commentId: '999001', message: 'need nav', navigateToTarget: true },
    );
    expect(gotoMock).toHaveBeenCalledTimes(1);
    expect(gotoMock).toHaveBeenCalledWith('https://web.example.invalid/333444/?comment_id=999001', undefined);
  });
});
