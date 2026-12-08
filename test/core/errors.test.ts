import { describe, expect, it } from 'vitest';
import {
  classifyHttpStatus,
  classifyUpstreamErrors,
  hasAnyNonNullData,
  isCheckpointSignal,
  isPreExecutionSchemaErrorMessage,
  isStaleOperationMessage,
  isTransientNetworkError,
  MetaGraphError,
  normalizeRawGraphErrors,
  stripHtmlTags,
} from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, mergeWireProfile } from '../../src/core/protocol/wire-profile.js';

describe('MetaGraphError & error taxonomy', () => {
  it('constructs MetaGraphError with defaults and optional metadata', () => {
    const cause = new Error('root failure');
    const err = new MetaGraphError({
      category: 'auth',
      message: 'Session invalid',
      code: 190,
      subcode: 463,
      httpStatus: 401,
      traceId: 'tr-1',
      operationKey: 'viewer.read',
      details: 'Expired token',
      cause,
    });

    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('MetaGraphError');
    expect(err.category).toBe('auth');
    expect(err.message).toBe('Session invalid');
    expect(err.code).toBe(190);
    expect(err.subcode).toBe(463);
    expect(err.httpStatus).toBe(401);
    expect(err.traceId).toBe('tr-1');
    expect(err.operationKey).toBe('viewer.read');
    expect(err.details).toBe('Expired token');
    expect(err.retryable).toBe(false);
    expect(err.preExecution).toBe(false);
    expect(err.cause).toBe(cause);
  });

  it('classifies stale_operation with preExecution=true when no data exists', () => {
    const frames = [{ data: null }];
    const errors = normalizeRawGraphErrors([{ message: 'No query with id 123', code: 1675012 }]);
    const classified = classifyUpstreamErrors(frames, errors, 'feed.list');

    expect(classified.category).toBe('stale_operation');
    expect(classified.preExecution).toBe(true);
    expect(classified.retryable).toBe(false);
    expect(classified.operationKey).toBe('feed.list');
    expect(classified.code).toBe(1675012);

    const persisted = classifyUpstreamErrors(
      [{}],
      normalizeRawGraphErrors([{ message: 'PersistedQueryNotFound' }]),
    );
    expect(persisted.category).toBe('stale_operation');
    expect(persisted.preExecution).toBe(true);
  });

  it('classifies schema_drift with preExecution=true when data only has null fields', () => {
    const frames = [{ data: { node: null } }];
    const errors = normalizeRawGraphErrors([
      { message: 'Unknown argument "foo" on field "Query.node".' },
      { message: 'Variable $input got invalid value' },
    ]);
    const classified = classifyUpstreamErrors(frames, errors, 'node.read');

    expect(classified.category).toBe('schema_drift');
    expect(classified.preExecution).toBe(true);
    expect(classified.retryable).toBe(false);
    expect(isPreExecutionSchemaErrorMessage('Cannot query field "x" on type "Query"')).toBe(true);
    expect(
      isPreExecutionSchemaErrorMessage('A server error missing_required_variable_value occurred'),
    ).toBe(true);
    expect(isStaleOperationMessage('No query with doc_id 999')).toBe(true);
  });

  it('sets preExecution=false on partial mutation data even with schema error text (Review Focus #2)', () => {
    const frames = [{ data: { story_create: { id: '1' } } }];
    const errors = normalizeRawGraphErrors([
      { message: 'Unknown argument "foo" on field "Mutation.story_create".' },
    ]);
    const classified = classifyUpstreamErrors(frames, errors, 'story.create');

    expect(hasAnyNonNullData(frames)).toBe(true);
    expect(classified.preExecution).toBe(false);
    expect(classified.category).toBe('upstream');
    expect(classified.retryable).toBe(false);
  });

  it('sets preExecution=false when deferred frame contains non-null data or mixed non-schema errors', () => {
    const deferredFrames = [{ data: { a: null } }, { data: { id: '1' }, path: ['story_create'] }];
    expect(hasAnyNonNullData(deferredFrames)).toBe(true);

    const mixedResult = classifyUpstreamErrors(
      [{ data: null }],
      normalizeRawGraphErrors([
        { message: 'Unknown argument "foo"' },
        { message: 'Runtime validation failed' },
      ]),
    );
    expect(mixedResult.preExecution).toBe(false);
  });

  it('classifies upstream codes for auth, rate_limit, invalid_cursor, checkpoint, and permission', () => {
    for (const code of [102, 190, 463, 467]) {
      const err = classifyUpstreamErrors([{ data: null }], [{ message: 'Auth failed', code }]);
      expect(err.category).toBe('auth');
    }

    const oauthErr = classifyUpstreamErrors(
      [{ data: null }],
      [{ message: 'Invalid token', type: 'OAuthException' }],
    );
    expect(oauthErr.category).toBe('auth');

    for (const code of [368, 1675004, 3252001]) {
      const err = classifyUpstreamErrors([{ data: null }], [{ message: 'Slow down', code }]);
      expect(err.category).toBe('rate_limit');
    }

    const cursorErr = classifyUpstreamErrors(
      [{ data: null }],
      [{ message: 'Cursor invalid', code: 1675011 }],
    );
    expect(cursorErr.category).toBe('invalid_cursor');

    const checkpointErr = classifyUpstreamErrors(
      [{ data: null }],
      [{ message: 'Action blocked', code: 2136001 }],
    );
    expect(checkpointErr.category).toBe('checkpoint');

    const checkpointTextErr = classifyUpstreamErrors(
      [{ data: null }],
      [{ message: 'Security verification required' }],
    );
    expect(checkpointTextErr.category).toBe('checkpoint');

    const permissionErr = classifyUpstreamErrors(
      [{ data: null }],
      [{ message: 'User is not authorized to view this resource' }],
    );
    expect(permissionErr.category).toBe('permission');
  });

  it('strips HTML tags from description.__html while preserving code, subcode, and traceId', () => {
    const traceKey = DEFAULT_WIRE_PROFILE.errorKeys.traceId;
    const rawErrors = [
      {
        message: 'Action failed',
        code: 368,
        subcode: 1404078,
        type: 'GraphMethodException',
        [traceKey]: 'AxTrace99',
        summary: { __html: '<b>Temporary</b> block &amp; limit' },
        description: {
          __html:
            'You can&#39;t use &lt;this&gt; &quot;feature&quot;.<br/>Please wait&nbsp;a bit.',
        },
      },
      'Plain <i>string</i> error',
    ];

    const normalized = normalizeRawGraphErrors(rawErrors);
    expect(normalized).toHaveLength(2);
    expect(normalized[0]).toEqual({
      message: 'Action failed',
      code: 368,
      subcode: 1404078,
      type: 'GraphMethodException',
      traceId: 'AxTrace99',
      summary: 'Temporary block & limit',
      description: 'You can\'t use <this> "feature". Please wait a bit.',
    });
    expect(normalized[1]?.message).toBe('Plain string error');
    expect(stripHtmlTags('<div>A &amp; B</div>')).toBe('A & B');

    const custom = normalizeRawGraphErrors(
      [{ message: 'Custom', custom_trace: 'tr-custom' }],
      'custom_trace',
    );
    expect(custom[0]?.traceId).toBe('tr-custom');
  });

  it('classifies HTTP status codes and checkpoint signals accurately', () => {
    expect(isCheckpointSignal('https://example.test/checkpoint/challenge')).toBe(true);
    expect(isCheckpointSignal('Session has expired')).toBe(true);
    expect(isCheckpointSignal('https://example.test/api/graphql/')).toBe(false);

    expect(classifyHttpStatus(401, 'Unauthorized').category).toBe('auth');
    expect(classifyHttpStatus(403, 'Forbidden').category).toBe('permission');
    expect(classifyHttpStatus(429, 'Too many requests').category).toBe('rate_limit');

    const badGateway = classifyHttpStatus(502, 'Bad Gateway', undefined, 'posts.list');
    expect(badGateway.category).toBe('network');
    expect(badGateway.retryable).toBe(true);
    expect(badGateway.httpStatus).toBe(502);
    expect(badGateway.operationKey).toBe('posts.list');

    expect(classifyHttpStatus(500, 'Internal error').category).toBe('upstream');
    expect(classifyHttpStatus(500, 'Internal error').retryable).toBe(false);
    expect(classifyHttpStatus(400, 'Bad request').category).toBe('upstream');
    expect(classifyHttpStatus(403, 'ok', 'https://example.test/two_factor').category).toBe(
      'checkpoint',
    );
    expect(classifyHttpStatus(200, 'Please complete security verification').category).toBe(
      'checkpoint',
    );
  });

  it('detects transient Node/Axios network error codes', () => {
    for (const code of [
      'ECONNRESET',
      'ETIMEDOUT',
      'ECONNABORTED',
      'ENOTFOUND',
      'EAI_AGAIN',
      'EPIPE',
      'ERR_NETWORK',
      'ERR_SSL_SSLV3_ALERT_CLOSE_NOTIFY',
      'EPROTO',
      'ERR_BAD_RESPONSE',
    ]) {
      const err = Object.assign(new Error('socket fail'), { code });
      expect(isTransientNetworkError(err)).toBe(true);
    }

    for (const msg of [
      'write EPROTO sslv3_alert_close_notify during handshake',
      'TLS failure: SSL alert number 0',
      'unexpected close_notify alert',
    ]) {
      expect(isTransientNetworkError(new Error(msg))).toBe(true);
      expect(isTransientNetworkError(new Error('outer', { cause: new Error(msg) }))).toBe(true);
    }

    const wrapped = new Error('wrapped', {
      cause: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    });
    expect(isTransientNetworkError(wrapped)).toBe(true);
    expect(isTransientNetworkError(new Error('regular error'))).toBe(false);
    expect(isTransientNetworkError(null)).toBe(false);
  });

  it('matches colon-delimited stale id messages, avoids greedy session.*expired matches, and maps 1357001/1357004 to auth', () => {
    expect(isPreExecutionSchemaErrorMessage('No query with id: 123')).toBe(true);
    expect(isPreExecutionSchemaErrorMessage('No query with doc_id: 456')).toBe(true);
    const colonErr = classifyUpstreamErrors(
      [{ data: null }],
      normalizeRawGraphErrors([{ message: 'No query with id: 123' }]),
    );
    expect(colonErr.category).toBe('stale_operation');
    expect(colonErr.preExecution).toBe(true);

    const longSessionGap = `session ${'x'.repeat(80)} expired`;
    expect(isCheckpointSignal(longSessionGap)).toBe(false);
    expect(isCheckpointSignal('Session has expired')).toBe(true);

    for (const code of [1357001, 1357004]) {
      const authErr = classifyUpstreamErrors(
        [{ data: null }],
        [{ message: 'Please log in', description: 'Session has expired', code }],
      );
      expect(authErr.category).toBe('auth');
      expect(authErr.code).toBe(code);
    }
  });
});

describe('WireProfile', () => {
  it('merges nested overrides cleanly without mutating DEFAULT_WIRE_PROFILE', () => {
    const initialWebOrigin = DEFAULT_WIRE_PROFILE.origins.web;
    const initialDocIdKey = DEFAULT_WIRE_PROFILE.formKeys.docId;
    const initialVersion = DEFAULT_WIRE_PROFILE.graphApiVersion;

    const custom = mergeWireProfile({
      origins: { web: 'https://custom.example.test' },
      formKeys: { docId: 'operation_id' },
      graphApiVersion: 'v25.0',
    });

    expect(custom.origins.web).toBe('https://custom.example.test');
    expect(custom.origins.business).toBe(DEFAULT_WIRE_PROFILE.origins.business);
    expect(custom.formKeys.docId).toBe('operation_id');
    expect(custom.formKeys.friendlyName).toBe(DEFAULT_WIRE_PROFILE.formKeys.friendlyName);
    expect(custom.graphApiVersion).toBe('v25.0');

    expect(DEFAULT_WIRE_PROFILE.origins.web).toBe(initialWebOrigin);
    expect(DEFAULT_WIRE_PROFILE.formKeys.docId).toBe(initialDocIdKey);
    expect(DEFAULT_WIRE_PROFILE.graphApiVersion).toBe(initialVersion);
  });
});
