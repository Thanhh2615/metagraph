import { describe, expect, it } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import {
  escapeRawJsonStringControls,
  parseJsonSafeBigInt,
  scanConcatenatedJson,
} from '../../src/core/protocol/json-scanner.js';
import { extractByPaths, parseWireResponse } from '../../src/core/protocol/response-parser.js';

function catchMetaGraphError(fn: () => unknown): MetaGraphError {
  try {
    fn();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(MetaGraphError);
    if (error instanceof MetaGraphError) {
      return error;
    }
  }
  throw new Error('Expected MetaGraphError to be thrown');
}

describe('json-scanner', () => {
  it('escapes raw control chars inside JSON string literals without breaking structure', () => {
    const raw = '{"msg":"line1\nline2\tcol\r\nend\u0007","ok":true}\n{"next":1}';
    const escaped = escapeRawJsonStringControls(raw);
    const frames = scanConcatenatedJson(escaped);
    expect(frames).toEqual([
      { msg: 'line1\nline2\tcol\r\nend\u0007', ok: true },
      { next: 1 },
    ]);
  });

  it('scans concatenated JSON objects without newline separators', () => {
    const frames = scanConcatenatedJson('{"a":1}{"b":{"nested":"{not_brace}"}}[1,2]');
    expect(frames).toEqual([{ a: 1 }, { b: { nested: '{not_brace}' } }, [1, 2]]);
  });

  it('rejects unclosed containers, mismatched delimiters, and trailing garbage with parse error', () => {
    for (const invalid of ['{"a":1', '{"a":[1}', '{"a":1} trailing', '   ', '123']) {
      const err = catchMetaGraphError(() => scanConcatenatedJson(invalid, 'op.scan'));
      expect(err.category).toBe('parse');
    }
  });
});

describe('parseWireResponse', () => {
  it('strips anchored anti-hijack prefix and parses single, NDJSON, array, and object payloads', () => {
    const single = parseWireResponse({
      status: 200,
      body: 'for (;;);{"data":{"viewer":{"id":"10","note":"for (;;);"}},"extensions":{"is_final":true}}',
    });
    expect(single.mergedData).toEqual({ viewer: { id: '10', note: 'for (;;);' } });
    expect(single.extensions).toEqual({ is_final: true });
    expect(single.errors).toEqual([]);

    const ndjson = parseWireResponse({
      status: 200,
      body: 'for (;;);\n{"data":{"first":"a\\nb"}}\n{"data":{"second":"line1\nline2"}}',
    });
    expect(ndjson.mergedData).toEqual({ first: 'a\nb', second: 'line1\nline2' });

    const preParsed = parseWireResponse({ status: 200, body: { data: { direct: true } } });
    expect(preParsed.mergedData).toEqual({ direct: true });

    const preParsedFrames = parseWireResponse({
      status: 200,
      body: [{ data: { a: 1 } }, { data: { b: 2 } }],
    });
    expect(preParsedFrames.mergedData).toEqual({ a: 1, b: 2 });
  });

  it('merges Relay @defer and @stream frames into mergedData while preserving sibling keys', () => {
    const payload = [
      JSON.stringify({
        data: {
          node: {
            id: 'grp-1',
            feed: {
              edges: [{ cursor: 'c1', node: null }],
              page_info: { has_next_page: true, end_cursor: 'c1' },
            },
          },
        },
        extensions: { is_final: false },
      }),
      JSON.stringify({
        data: { id: 'post-1', text: 'Deferred body' },
        path: ['node', 'feed', 'edges', 0, 'node'],
        extensions: { is_final: true },
      }),
    ].join('\n');

    const parsed = parseWireResponse({ status: 200, body: payload });
    expect(parsed.frames).toHaveLength(2);
    expect(parsed.mergedData).toEqual({
      node: {
        id: 'grp-1',
        feed: {
          edges: [{ cursor: 'c1', node: { id: 'post-1', text: 'Deferred body' } }],
          page_info: { has_next_page: true, end_cursor: 'c1' },
        },
      },
    });
    expect(parsed.extensions).toEqual({ is_final: true });
  });

  it('rejects prototype pollution in incremental frame paths and data keys (Review Focus #1)', () => {
    const protoPayload = [
      JSON.stringify({ data: { ok: true } }),
      JSON.stringify({ data: { polluted: 'yes' }, path: ['__proto__', 'polluted'] }),
    ].join('\n');

    const protoErr = catchMetaGraphError(() =>
      parseWireResponse({ status: 200, body: protoPayload }, { operationKey: 'feed.defer' }),
    );
    expect(protoErr.category).toBe('parse');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();

    const ctorPayload = [
      JSON.stringify({ data: { ok: true } }),
      JSON.stringify({ data: { evil: true }, path: ['constructor', 'prototype', 'evil'] }),
    ].join('\n');

    const ctorErr = catchMetaGraphError(() =>
      parseWireResponse({ status: 200, body: ctorPayload }),
    );
    expect(ctorErr.category).toBe('parse');
    expect(({} as Record<string, unknown>)['evil']).toBeUndefined();

    const dataProtoParsed = parseWireResponse({
      status: 200,
      body: '{"data":{"__proto__":{"polluted":"yes"},"safe":1}}',
    });
    expect(dataProtoParsed.mergedData).toEqual({ safe: 1 });
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });

  it('rejects sparse DoS array indices, negative indices, and non-array frame paths', () => {
    for (const badPath of [['list', 100001], ['list', -1], 'not-an-array']) {
      const payload = [
        JSON.stringify({ data: { list: [] } }),
        JSON.stringify({ data: { id: 'x' }, path: badPath }),
      ].join('\n');
      const err = catchMetaGraphError(() => parseWireResponse({ status: 200, body: payload }));
      expect(err.category).toBe('parse');
    }
  });

  it('rejects HTTP errors, checkpoint URLs/HTML, generic HTML, empty bodies, malformed JSON, and empty payload envelopes', () => {
    const cases: Array<{
      raw: Parameters<typeof parseWireResponse>[0];
      category: MetaGraphError['category'];
      retryable?: boolean;
      preExecution?: boolean;
    }> = [
      { raw: { status: 401, body: 'Unauthorized' }, category: 'auth' },
      { raw: { status: 403, body: 'Forbidden' }, category: 'permission' },
      { raw: { status: 429, body: 'Rate limited' }, category: 'rate_limit' },
      { raw: { status: 502, body: 'Bad Gateway' }, category: 'network', retryable: true },
      {
        raw: {
          status: 200,
          body: '{"data":{}}',
          finalUrl: 'https://example.test/checkpoint/?next=1',
        },
        category: 'checkpoint',
      },
      {
        raw: { status: 200, body: '<html><body>Login required</body></html>' },
        category: 'checkpoint',
      },
      {
        raw: { status: 200, body: '<!doctype html><html><body>Error page</body></html>' },
        category: 'parse',
      },
      { raw: { status: 200, body: '   ' }, category: 'parse' },
      { raw: { status: 200, body: 123 }, category: 'parse' },
      { raw: { status: 200, body: '123' }, category: 'parse' },
      { raw: { status: 200, body: '{"data":' }, category: 'parse' },
      { raw: { status: 200, body: '{"data":{}} trailing' }, category: 'parse' },
      {
        raw: { status: 200, body: '{"payload":{}}' },
        category: 'stale_operation',
        preExecution: true,
      },
    ];

    for (const testCase of cases) {
      const metaErr = catchMetaGraphError(() =>
        parseWireResponse(testCase.raw, { operationKey: 'test.op' }),
      );
      expect(metaErr.category).toBe(testCase.category);
      if (testCase.retryable !== undefined) {
        expect(metaErr.retryable).toBe(testCase.retryable);
      }
      if (testCase.preExecution !== undefined) {
        expect(metaErr.preExecution).toBe(testCase.preExecution);
      }
    }
  });

  it('collects errors across frames and respects allowErrorFrames option', () => {
    const payload = [
      JSON.stringify({ data: { node: { id: '1' } }, errors: [{ message: 'Minor warn', code: 1 }] }),
      JSON.stringify({
        data: { extra: true },
        path: ['node'],
        error: { message: 'Slow down', code: 368 },
      }),
    ].join('\n');

    expect(() => parseWireResponse({ status: 200, body: payload })).toThrow(MetaGraphError);

    const allowed = parseWireResponse(
      { status: 200, body: payload },
      { allowErrorFrames: true },
    );
    expect(allowed.mergedData).toEqual({ node: { id: '1', extra: true } });
    expect(allowed.errors).toHaveLength(2);
    expect(allowed.errors[1]?.code).toBe(368);
  });

  it('normalizes and classifies legacy numeric __ar error envelopes without swallowing them', () => {
    const loginErr = catchMetaGraphError(() =>
      parseWireResponse({
        status: 200,
        body: 'for (;;);{"__ar":1,"error":1357001,"errorSummary":"Please log in","errorDescription":"Your session has expired","payload":null}',
      }),
    );
    expect(loginErr.category).toBe('auth');
    expect(loginErr.code).toBe(1357001);
    expect(loginErr.message).toBe('Please log in');

    const csrfErr = catchMetaGraphError(() =>
      parseWireResponse({
        status: 200,
        body: { __ar: 1, error: 1357004, payload: null },
      }),
    );
    expect(csrfErr.category).toBe('auth');
    expect(csrfErr.code).toBe(1357004);
    expect(csrfErr.message).toBe('Upstream request failed (error 1357004)');

    const zeroOk = parseWireResponse({
      status: 200,
      body: { __ar: 1, error: 0, data: { ok: true } },
    });
    expect(zeroOk.mergedData).toEqual({ ok: true });
    expect(zeroOk.errors).toEqual([]);
  });
});

describe('extractByPaths', () => {
  it('picks first defined candidate path, supports array indices, and skips forbidden keys', () => {
    const payload = {
      data: {
        node_v2: {
          group_feed: {
            edges: [{ node: { id: 'post-42' } }],
          },
        },
      },
    };

    const feed = extractByPaths<{ edges: unknown[] }>(payload, [
      'data.node.group_feed',
      'data.node_v2.group_feed',
    ]);
    expect(feed).toEqual({ edges: [{ node: { id: 'post-42' } }] });

    const firstId = extractByPaths<string>(payload, [
      'data.__proto__.polluted',
      'data.node_v2.group_feed.edges.0.node.id',
    ]);
    expect(firstId).toBe('post-42');

    expect(extractByPaths(payload, ['__proto__.toString', 'constructor.name'])).toBeUndefined();
    expect(extractByPaths(payload, [])).toBeUndefined();
  });
});

describe('parseJsonSafeBigInt', () => {
  it('quotes unquoted 16+ digit integers while preserving short ints, floats, scientific notation, and strings', () => {
    const raw =
      '{"uid":61551234567890123,"short":123456789012345,"neg":-61551234567890123,' +
      '"float":1234567890123456.5,"sci":1234567890123456e2,"text":"keep \\"61551234567890123\\" raw"}';
    const parsed = parseJsonSafeBigInt(raw) as Record<string, unknown>;
    expect(parsed['uid']).toBe('61551234567890123');
    expect(parsed['short']).toBe(123456789012345);
    expect(parsed['neg']).toBe('-61551234567890123');
    expect(typeof parsed['float']).toBe('number');
    expect(typeof parsed['sci']).toBe('number');
    expect(parsed['text']).toBe('keep "61551234567890123" raw');

    const frames = scanConcatenatedJson('{"id":90071992547409931}\n{"id":42}');
    expect(frames).toEqual([{ id: '90071992547409931' }, { id: 42 }]);
  });
});
