import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import {
  extractConnection,
  parseCompactCount,
  readPath,
  requireNonEmpty,
  requirePositiveId,
  sleepAbortable,
  toExecuteOptions,
  type DomainContext,
} from '../../src/domains/_shared/context.js';
import { paginateCursor } from '../../src/domains/_shared/pagination.js';
import {
  decodeFeedbackId,
  encodeApprovalTargetId,
  encodeFeedbackId,
  extractFeedbackId,
  normalizeCommentIdentity,
} from '../../src/domains/_shared/feedback.js';
import {
  buildMentionMessage,
  convertDigitsToKeycaps,
  createClientMutationId,
  extractMentionIds,
  formatCommentMessage,
  spinText,
  toRichTextBlocks,
} from '../../src/domains/_shared/text.js';

describe('domains/_shared/context', () => {
  it('maps DomainCallOptions into ExecuteOptions cleanly without undefined properties', () => {
    expect(toExecuteOptions()).toBeUndefined();
    expect(toExecuteOptions({})).toBeUndefined();

    const ac = new AbortController();
    const mapped = toExecuteOptions(
      {
        actorId: '10002',
        anonymous: true,
        transport: 'http',
        businessId: '9988',
        timeoutMs: 5_000,
        signal: ac.signal,
      },
      { compress: true, allowErrorFrames: true },
    );

    expect(mapped).toEqual({
      expectedActorId: '10002',
      anonymous: true,
      transport: 'http',
      businessId: '9988',
      timeoutMs: 5_000,
      signal: ac.signal,
      compress: true,
      allowErrorFrames: true,
    });
    expect('expectedActorId' in (toExecuteOptions({ expectedActorId: '55' }) ?? {})).toBe(true);

    const mockContext: DomainContext = {
      executor: {
        execute: async () => {
          throw new Error('stub');
        },
      },
    };
    expect(mockContext.executor).toBeDefined();
  });

  it('validates non-empty strings and positive numeric IDs with MetaGraphError(validation)', () => {
    expect(requireNonEmpty('  hello  ', 'query')).toBe('hello');
    expect(() => requireNonEmpty('   ', 'query')).toThrowError(MetaGraphError);

    expect(requirePositiveId(' 123456 ', 'groupId')).toBe('123456');
    for (const bad of ['', '0', '0123', '-5', '12abc', '../etc']) {
      try {
        requirePositiveId(bad, 'targetId');
        throw new Error(`Expected failure for ${bad}`);
      } catch (err: unknown) {
        expect(err).toBeInstanceOf(MetaGraphError);
        if (err instanceof MetaGraphError) {
          expect(err.category).toBe('validation');
        }
      }
    }
  });

  it('safely navigates paths, blocks prototype keys, extracts Relay connections, and parses compact counts', async () => {
    const payload = {
      viewer: {
        profile: { name: 'Alice' },
        groups_feed: {
          count: 42,
          edges: [
            { node: { id: 'g1', name: 'Alpha' }, cursor: 'c1' },
            { node: null, cursor: 'c-null' },
            { node: { id: 'g2', name: 'Beta' }, cursor: 'c2' },
          ],
          page_info: { has_next_page: true, end_cursor: 'c2' },
        },
        nodes_only: {
          nodes: [{ id: 'n1' }],
          pageInfo: { hasNextPage: false, endCursor: '' },
        },
      },
    };

    expect(readPath(payload, 'viewer.profile.name')).toBe('Alice');
    expect(readPath(payload, ['viewer.missing', 'viewer.profile.name'])).toBe('Alice');
    expect(readPath(payload, 'viewer.__proto__')).toBeUndefined();
    expect(readPath(payload, 'viewer.groups_feed.edges.0.node.id')).toBe('g1');

    const conn = extractConnection(payload, [
      'viewer.absent',
      'viewer.groups_feed',
    ]);
    expect(conn).toEqual({
      items: [
        { id: 'g1', name: 'Alpha' },
        { id: 'g2', name: 'Beta' },
      ],
      hasNextPage: true,
      endCursor: 'c2',
      totalCount: 42,
    });

    const nodesConn = extractConnection(payload, ['viewer.nodes_only']);
    expect(nodesConn).toEqual({
      items: [{ id: 'n1' }],
      hasNextPage: false,
    });

    expect(parseCompactCount('291,5K thành viên')).toBe(291_500);
    expect(parseCompactCount('3.2M members')).toBe(3_200_000);
    expect(parseCompactCount('1,234 members')).toBe(1_234);
    expect(parseCompactCount('1.5B')).toBe(1_500_000_000);
    expect(parseCompactCount(980)).toBe(980);
    expect(parseCompactCount('invalid')).toBe(0);

    const ac = new AbortController();
    ac.abort();
    await expect(sleepAbortable(50, ac.signal)).rejects.toThrow(/aborted/i);
  });
});

describe('domains/_shared/pagination', () => {
  it('deduplicates by getId, enforces maxItems/maxPages, and stops on non-advancing cursors', async () => {
    const seenCursors: Array<string | undefined> = [];
    const result = await paginateCursor({
      getId: (item: { readonly id: string }) => item.id,
      maxItems: 3,
      fetchPage: async (cursor) => {
        seenCursors.push(cursor);
        if (cursor === undefined) {
          return {
            items: [{ id: 'a' }, { id: 'b' }, { id: 'a' }],
            hasNextPage: true,
            endCursor: 'c1',
          };
        }
        return {
          items: [{ id: 'b' }, { id: 'c' }, { id: 'd' }],
          hasNextPage: true,
          endCursor: 'c2',
        };
      },
    });

    expect(seenCursors).toEqual([undefined, 'c1']);
    expect(result).toEqual({
      items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      pagesFetched: 2,
      hasMore: true,
      nextCursor: 'c2',
    });

    const staleCursorFetch = vi.fn(async (cursor?: string) => ({
      items: cursor === undefined ? [{ id: '1' }] : [{ id: '2' }],
      hasNextPage: true,
      endCursor: 'same-cursor',
    }));
    const staleResult = await paginateCursor({
      getId: (item: { readonly id: string }) => item.id,
      fetchPage: staleCursorFetch,
    });
    expect(staleCursorFetch).toHaveBeenCalledTimes(2);
    expect(staleResult).toEqual({
      items: [{ id: '1' }, { id: '2' }],
      pagesFetched: 2,
      hasMore: false,
    });
  });

  it('defaults maxPages to 100, honors AbortSignal, and resets once on invalid first cursor', async () => {
    let pageCounter = 0;
    const hundredResult = await paginateCursor({
      getId: (item: { readonly id: string }) => item.id,
      fetchPage: async () => {
        pageCounter += 1;
        return {
          items: [{ id: `item-${pageCounter}` }],
          hasNextPage: true,
          endCursor: `cur-${pageCounter}`,
        };
      },
    });
    expect(hundredResult.pagesFetched).toBe(100);
    expect(hundredResult.items).toHaveLength(100);
    expect(hundredResult.hasMore).toBe(true);
    expect(hundredResult.nextCursor).toBe('cur-100');

    const resetFetch = vi.fn(async (cursor?: string) => {
      if (cursor === 'expired-first') {
        throw new MetaGraphError({ category: 'invalid_cursor', message: 'Cursor expired' });
      }
      return {
        items: [{ id: 'fresh-1' }],
        hasNextPage: false,
      };
    });
    const resetResult = await paginateCursor({
      getId: (item: { readonly id: string }) => item.id,
      initialCursor: 'expired-first',
      resetOnInvalidFirstCursor: true,
      fetchPage: resetFetch,
    });
    expect(resetFetch).toHaveBeenCalledTimes(2);
    expect(resetFetch.mock.calls[0]?.[0]).toBe('expired-first');
    expect(resetFetch.mock.calls[1]?.[0]).toBeUndefined();
    expect(resetResult.items).toEqual([{ id: 'fresh-1' }]);

    await expect(
      paginateCursor({
        getId: (item: { readonly id: string }) => item.id,
        initialCursor: 'expired-first',
        resetOnInvalidFirstCursor: false,
        fetchPage: resetFetch,
      }),
    ).rejects.toBeInstanceOf(MetaGraphError);

    const ac = new AbortController();
    ac.abort();
    await expect(
      paginateCursor({
        getId: (item: { readonly id: string }) => item.id,
        signal: ac.signal,
        fetchPage: async () => ({ items: [], hasNextPage: false }),
      }),
    ).rejects.toMatchObject({ category: 'aborted' });

    const delayAc = new AbortController();
    let delayAbortCaught: unknown;
    try {
      await paginateCursor({
        getId: (item: { readonly id: string }) => item.id,
        delayMs: 200,
        signal: delayAc.signal,
        fetchPage: async () => {
          setTimeout(() => delayAc.abort(), 5);
          return { items: [{ id: 'p1' }], hasNextPage: true, endCursor: 'c1' };
        },
      });
    } catch (error: unknown) {
      delayAbortCaught = error;
    }
    expect(delayAbortCaught).toBeInstanceOf(MetaGraphError);
    if (delayAbortCaught instanceof MetaGraphError) {
      expect(delayAbortCaught.category).toBe('aborted');
    }
  });
});

describe('domains/_shared/feedback', () => {
  it('encodes and decodes feedback IDs idempotently without atob', () => {
    const encoded = encodeFeedbackId('987654321');
    expect(encoded).toBe(Buffer.from('feedback:987654321', 'utf8').toString('base64'));
    expect(encodeFeedbackId('feedback:987654321')).toBe(encoded);
    expect(encodeFeedbackId(encoded)).toBe(encoded);
    expect(encodeFeedbackId('   ')).toBe('');

    expect(decodeFeedbackId(encoded)).toBe('987654321');
    expect(decodeFeedbackId('feedback:987_654')).toBe('987_654');
    expect(decodeFeedbackId(Buffer.from('other:123', 'utf8').toString('base64'))).toBeUndefined();
    expect(decodeFeedbackId('not-base64!')).toBeUndefined();
    expect(decodeFeedbackId('')).toBeUndefined();
  });

  it('extracts feedback IDs from nested frames and encodes approval target IDs', () => {
    const expected = encodeFeedbackId('555111');
    expect(
      extractFeedbackId([
        {
          data: {
            node: {
              ufi_renderer: {
                feedback: { __typename: 'Feedback', id: 'feedback:555111' },
              },
            },
          },
        },
      ]),
    ).toBe(expected);

    expect(
      extractFeedbackId({
        frames: [],
        mergedData: {
          mediaset: {
            currMedia: {
              edges: [{ node: { feedback: { __typename: 'Feedback', id: expected } } }],
            },
          },
        },
        errors: [],
      }),
    ).toBe(expected);

    expect(
      extractFeedbackId({
        data: { node: { feedback: { __typename: 'Story', id: 'feedback:555111' } } },
      }),
    ).toBeUndefined();

    expect(encodeApprovalTargetId('10001', '90009')).toBe(
      Buffer.from('S:_I10001:VK:90009', 'utf8').toString('base64'),
    );
    expect(() => encodeApprovalTargetId('bad-id', '90009')).toThrowError(MetaGraphError);
  });

  it('normalizes composite IDs, base64 tokens, and permalink comment identities', () => {
    expect(normalizeCommentIdentity('111', '555')).toEqual({
      parentId: '111',
      commentId: '555',
      reply: false,
    });

    expect(normalizeCommentIdentity('111', '111')).toEqual({
      parentId: '111',
      commentId: '111',
      reply: false,
    });

    expect(
      normalizeCommentIdentity('https://web.example.invalid/posts/111', '555', {
        allowedHosts: ['web.example.invalid'],
      }),
    ).toEqual({
      parentId: '111',
      commentId: '555',
      reply: false,
      permalink: 'https://web.example.invalid/posts/111',
    });

    expect(() =>
      normalizeCommentIdentity('https://web.example.invalid/', '555', {
        allowedHosts: ['web.example.invalid'],
      }),
    ).toThrowError(MetaGraphError);

    const b64Comment = Buffer.from('comment:111_555', 'utf8').toString('base64');
    expect(normalizeCommentIdentity('', b64Comment)).toEqual({
      parentId: '111',
      commentId: '555',
      reply: false,
    });

    expect(
      normalizeCommentIdentity(
        '',
        'https://web.example.invalid/posts/111?comment_id=555&reply_comment_id=777',
        { allowedHosts: ['web.example.invalid'] },
      ),
    ).toEqual({
      parentId: '111',
      commentId: '777',
      reply: true,
      permalink: 'https://web.example.invalid/posts/111?comment_id=555&reply_comment_id=777',
    });

    expect(() => normalizeCommentIdentity('111', '222_555')).toThrowError(MetaGraphError);
    expect(() =>
      normalizeCommentIdentity('', 'http://web.example.invalid/posts/111?comment_id=555'),
    ).toThrowError(MetaGraphError);
    expect(() =>
      normalizeCommentIdentity('', 'https://evil.example.test/posts/111?comment_id=555', {
        allowedHosts: ['web.example.invalid'],
      }),
    ).toThrowError(MetaGraphError);
  });
});

describe('domains/_shared/text', () => {
  it('spins spintax options and expands special placeholders cleanly', () => {
    expect(spinText('')).toBe('');
    expect(spinText('{Hello | Hi} {world|friend}', { index: 1 })).toBe('Hi friend');

    const fixedDate = new Date('2026-06-15T08:30:00Z');
    const spun = spinText('t=$text n=$number ts=$timespan d=$date tm=$time s=$smile', {
      random: () => 0,
      now: () => fixedDate,
    });
    expect(spun).toContain('t=AAAAAA ');
    expect(spun).toContain('n=0 ');
    expect(spun).toContain(`ts=${Math.floor(fixedDate.getTime() / 1000)} `);
    expect(spun).toContain(`d=${fixedDate.toLocaleDateString()} `);
    expect(spun).toContain(`tm=${fixedDate.toLocaleString()} `);
    expect(spun).not.toContain('$timespan');
    expect(spun).not.toContain('$smile');
  });

  it('converts digit placeholders to keycaps and extracts/builds mention ranges accurately', async () => {
    expect(convertDigitsToKeycaps('Top [q12] & [q0]')).toBe(
      'Top 1\uFE0F\u20E32\uFE0F\u20E3 & 0\uFE0F\u20E3',
    );

    const mentions = extractMentionIds('👋 Hi @[1001] and @[2002]!');
    expect(mentions).toEqual([
      { entity: { id: '1001' }, offset: 5, length: 7 },
      { entity: { id: '2002' }, offset: 17, length: 7 },
    ]);

    const built = await buildMentionMessage('👋 Hi @[1001] and @[2002]', async (id) =>
      id === '1001' ? 'Alice' : undefined,
    );
    expect(built).toEqual({
      text: '👋 Hi Alice and @[2002]',
      ranges: [
        { entity: { id: '1001' }, offset: 5, length: 5 },
        { entity: { id: '2002' }, offset: 15, length: 7 },
      ],
    });

    const formatted = await formatCommentMessage(
      'Check @https://web.example.invalid/a\u200B @[1001]',
      async () => 'Alice',
    );
    expect(formatted.text).toBe('Check https://web.example.invalid/a Alice');
    expect(formatted.hasUrl).toBe(true);
    expect(formatted.ranges).toEqual([{ entity: { id: '1001' }, offset: 36, length: 5 }]);
  });

  it('formats RichText JSON blocks idempotently and generates UUID mutation IDs', () => {
    const rich = toRichTextBlocks('Line 1\nLine 2');
    const parsed: unknown = JSON.parse(rich);
    expect(parsed).toEqual({
      blocks: ['Line 1', 'Line 2'],
      block_types: [0, 0],
      block_depths: [0, 0],
      block_data: ['{}', '{}'],
      inline_styles: ['[]', '[]'],
      entities: ['[]', '[]'],
      entity_map: '{}',
    });
    expect(toRichTextBlocks(rich)).toBe(rich);

    const id1 = createClientMutationId();
    const id2 = createClientMutationId();
    expect(id1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(id1).not.toBe(id2);
  });
});
