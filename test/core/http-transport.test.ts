import http from 'node:http';
import https from 'node:https';
import { gunzipSync } from 'node:zlib';
import axios, { AxiosHeaders, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import type { SessionContext } from '../../src/core/session/session-store.js';
import { buildSyntheticTokens } from '../../src/core/session/token-extractor.js';
import type { GraphRequest } from '../../src/core/transport/contracts.js';
import * as retryModule from '../../src/core/utils/retry.js';
import {
  buildGraphFormBody,
  HttpTransport,
} from '../../src/core/transport/http-transport.js';
import { buildProxyUrl, createProxyAgents } from '../../src/core/transport/proxy-agent.js';

function createSessionContext(overrides?: Partial<SessionContext>): SessionContext {
  const tokens = buildSyntheticTokens(
    {
      csrfToken: 'CSRF_TOK_1',
      csrfTokenAlt: 'CSRF_ALT_1',
      lsdToken: 'LSD_TOK_1',
      rev: '1019000111',
      spinR: '1019000111',
      spinB: 'trunk',
      spinT: '1700000100',
      hasteSession: '20001.HYP:pkg.2.1',
      hsi: '7400000000000000001',
      dyn: '7Az',
      csr: 'g8k',
      reqSeq: 12,
    },
    1_700_000_100_000,
  );

  return {
    channel: 'web',
    userId: '10001',
    activeActorId: '20002',
    anonymous: false,
    cookieHeader: `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001; ${DEFAULT_WIRE_PROFILE.cookies.activeActorId}=20002; ${DEFAULT_WIRE_PROFILE.cookies.sessionSecret}=sec`,
    tokens,
    ...overrides,
  };
}

function createGraphRequest(overrides?: Partial<GraphRequest>): GraphRequest {
  return {
    operationKey: 'feed.list',
    friendlyName: 'FeedListQuery',
    kind: 'query',
    docId: '9876543210',
    channel: 'web',
    variables: { count: 10, cursor: 'abc' },
    ...overrides,
  };
}

function createMockClient(adapterImpl: AxiosAdapter) {
  const adapter = vi.fn<AxiosAdapter>(adapterImpl);
  const client = axios.create({ adapter });
  return { adapter, client };
}

function makeAxiosError(message: string, code: string, config: InternalAxiosRequestConfig): Error {
  return Object.assign(new Error(message), { code, config, isAxiosError: true });
}

async function catchMetaGraphError(promise: Promise<unknown>): Promise<MetaGraphError> {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(MetaGraphError);
    if (error instanceof MetaGraphError) {
      return error;
    }
  }
  throw new Error('Expected MetaGraphError to be thrown');
}

function getHeaderCaseInsensitive(
  headers: InternalAxiosRequestConfig['headers'] | Record<string, unknown>,
  name: string,
): unknown {
  if (headers instanceof AxiosHeaders) {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [key, val] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      return val;
    }
  }
  return undefined;
}

function assertValidOutgoingHeaders(
  headers: InternalAxiosRequestConfig['headers'] | Record<string, unknown>,
): void {
  const entries =
    headers instanceof AxiosHeaders ? Object.entries(headers.toJSON()) : Object.entries(headers);
  expect(entries.length).toBeGreaterThan(0);
  for (const [name, value] of entries) {
    if (value === undefined) continue;
    http.validateHeaderName(name);
    if (typeof value === 'string' || typeof value === 'number') {
      http.validateHeaderValue(name, String(value));
    } else if (Array.isArray(value)) {
      for (const item of value) http.validateHeaderValue(name, String(item));
    }
  }
}

describe('proxy-agent', () => {
  it('defaults rejectUnauthorized to true and disables it only when insecureTls is true', () => {
    const direct = createProxyAgents();
    expect(direct.httpAgent).toBeInstanceOf(http.Agent);
    expect(direct.httpsAgent).toBeInstanceOf(https.Agent);
    expect(direct.rejectUnauthorized).toBe(true);

    const strictProxy = createProxyAgents({ url: 'https://proxy.example.test:8443' });
    expect(strictProxy.httpAgent).toBeInstanceOf(HttpsProxyAgent);
    expect(strictProxy.httpsAgent).toBeInstanceOf(HttpsProxyAgent);
    expect(strictProxy.rejectUnauthorized).toBe(true);
    if (strictProxy.httpsAgent instanceof HttpsProxyAgent) {
      expect(strictProxy.httpsAgent.connectOpts.rejectUnauthorized).toBe(true);
    }

    const insecureProxy = createProxyAgents({
      url: 'https://proxy.example.test:8443',
      insecureTls: true,
    });
    expect(insecureProxy.rejectUnauthorized).toBe(false);
    if (insecureProxy.httpsAgent instanceof HttpsProxyAgent) {
      expect(insecureProxy.httpsAgent.connectOpts.rejectUnauthorized).toBe(false);
    }
  });

  it('supports socks5 proxies, injects credentials safely, and rejects unsupported protocols', () => {
    const socksUrl = buildProxyUrl({
      url: 'socks5://proxy.example.test:1080',
      username: 'alice',
      password: 'p@ss:word/1',
    });
    expect(socksUrl).toBe('socks5://alice:p%40ss%3Aword%2F1@proxy.example.test:1080');

    const httpUrl = buildProxyUrl({
      url: 'http://proxy.example.test:8080',
      username: 'bob',
      password: 'secret',
    });
    expect(httpUrl).toBe('http://bob:secret@proxy.example.test:8080/');

    const socksAgents = createProxyAgents({ url: 'socks5://proxy.example.test:1080' });
    expect(socksAgents.httpAgent).toBeInstanceOf(SocksProxyAgent);
    expect(socksAgents.httpsAgent).toBeInstanceOf(SocksProxyAgent);
    expect(socksAgents.rejectUnauthorized).toBe(true);

    let capturedErr: unknown;
    try {
      buildProxyUrl({ url: 'ftp://proxy.example.test:21' });
    } catch (err: unknown) {
      capturedErr = err;
    }
    expect(capturedErr).toBeInstanceOf(MetaGraphError);
    if (capturedErr instanceof MetaGraphError) {
      expect(capturedErr.category).toBe('validation');
    }

    expect(() => buildProxyUrl({ url: '' })).toThrow(MetaGraphError);
    expect(() => buildProxyUrl({ url: 'socks5:///path' })).toThrow(MetaGraphError);
  });
});

describe('HttpTransport', () => {
  it('serializes WireProfile formKeys, headers, channel origins, and anonymous user agent', async () => {
    const { formKeys, headers, origins, paths } = DEFAULT_WIRE_PROFILE;
    const context = createSessionContext();
    const request = createGraphRequest({
      clientDocId: 'client-123',
      businessId: 'biz-77',
      analyticsTags: ['tag_a'],
      extraHeaders: { 'x-custom-trace': 'trace-9' },
    });

    const bodyStr = buildGraphFormBody(request, context, DEFAULT_WIRE_PROFILE);
    const params = new URLSearchParams(bodyStr);

    expect(params.get(formKeys.docId)).toBe('9876543210');
    expect(params.get(formKeys.clientDocId)).toBe('client-123');
    expect(params.get(formKeys.friendlyName)).toBe('FeedListQuery');
    expect(params.get(formKeys.variables)).toBe(JSON.stringify(request.variables));
    expect(params.get(formKeys.csrfToken)).toBe('CSRF_TOK_1');
    expect(params.get(formKeys.csrfTokenAlt)).toBe('CSRF_ALT_1');
    expect(params.get(formKeys.lsdToken)).toBe('LSD_TOK_1');
    expect(params.get(formKeys.jazoest)).toBe(context.tokens.jazoest);
    expect(params.get(formKeys.actorId)).toBe('20002');
    expect(params.get(formKeys.userId)).toBe('10001');
    expect(params.get(formKeys.reqCounter)).toBe('c');
    expect(params.get(formKeys.businessId)).toBe('biz-77');
    expect(params.get(formKeys.analyticsTags)).toBe('["tag_a"]');

    const capturedConfigs: InternalAxiosRequestConfig[] = [];
    const { client } = createMockClient(async (config) => {
      capturedConfigs.push(config);
      return {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        data: '{"data":{"ok":true}}',
        config,
      };
    });

    const transport = new HttpTransport({ axiosInstance: client });
    await transport.send(request, context);
    await transport.send(
      createGraphRequest({ channel: 'business' }),
      createSessionContext({ anonymous: true, cookieHeader: '' }),
    );
    await transport.send(createGraphRequest({ channel: 'mobile' }), context);

    expect(capturedConfigs).toHaveLength(3);
    const first = capturedConfigs[0];
    expect(first?.url).toBe(`${origins.web}${paths.graphql}`);
    assertValidOutgoingHeaders(first?.headers ?? {});
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, 'cookie')).toBe(context.cookieHeader);
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, headers.friendlyName)).toBe('FeedListQuery');
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, headers.lsd)).toBe('LSD_TOK_1');
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, 'user-agent')).toBe(headers.userAgent);
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, 'sec-ch-ua')).toBe(headers.secChUa);
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, 'sec-ch-ua-mobile')).toBe(
      headers.secChUaMobile,
    );
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, 'sec-ch-ua-platform')).toBe(
      headers.secChUaPlatform,
    );
    expect(getHeaderCaseInsensitive(first?.headers ?? {}, 'x-custom-trace')).toBe('trace-9');

    const second = capturedConfigs[1];
    expect(second?.url).toBe(`${origins.business}${paths.graphql}`);
    assertValidOutgoingHeaders(second?.headers ?? {});
    expect(getHeaderCaseInsensitive(second?.headers ?? {}, 'user-agent')).toBe(
      headers.anonymousUserAgent,
    );
    expect(getHeaderCaseInsensitive(second?.headers ?? {}, 'sec-ch-ua')).toBeUndefined();
    expect(getHeaderCaseInsensitive(second?.headers ?? {}, 'sec-ch-ua-mobile')).toBeUndefined();
    expect(getHeaderCaseInsensitive(second?.headers ?? {}, 'sec-ch-ua-platform')).toBeUndefined();
    expect(getHeaderCaseInsensitive(second?.headers ?? {}, 'cookie')).toBeUndefined();

    const third = capturedConfigs[2];
    expect(third?.url).toBe(`${origins.mobileGraph}${paths.graphql}`);
  });

  it('gzips request body and sets Content-Encoding when compress is true', async () => {
    let capturedData: unknown;
    let capturedEncoding: unknown;
    const { client } = createMockClient(async (config) => {
      capturedData = config.data;
      capturedEncoding = getHeaderCaseInsensitive(config.headers, 'content-encoding');
      return {
        status: 200,
        statusText: 'OK',
        headers: {},
        data: '{"data":{"ok":true}}',
        config,
      };
    });

    const context = createSessionContext();
    const request = createGraphRequest({ compress: true });
    const expectedForm = buildGraphFormBody(request, context, DEFAULT_WIRE_PROFILE);

    const transport = new HttpTransport({ axiosInstance: client });
    const response = await transport.send(request, context);

    expect(response.status).toBe(200);
    expect(capturedEncoding).toBe('gzip');
    expect(Buffer.isBuffer(capturedData)).toBe(true);
    if (Buffer.isBuffer(capturedData)) {
      expect(gunzipSync(capturedData).toString('utf8')).toBe(expectedForm);
    }
  });

  it('retries transient ECONNRESET and HTTP 503 for queries up to maxRetries and succeeds on attempt 3', async () => {
    let attempt = 0;
    const { adapter, client } = createMockClient(async (config) => {
      attempt += 1;
      if (attempt === 1) {
        throw makeAxiosError('socket hang up', 'ECONNRESET', config);
      }
      if (attempt === 2) {
        return {
          status: 503,
          statusText: 'Service Unavailable',
          headers: {},
          data: 'Service Unavailable',
          config,
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: { 'x-trace': 'ok' },
        data: '{"data":{"viewer":{"id":"1"}}}',
        config,
      };
    });

    const transport = new HttpTransport({
      axiosInstance: client,
      maxRetries: 2,
      baseRetryDelayMs: 0,
    });

    const result = await transport.send(createGraphRequest({ kind: 'query' }), createSessionContext());

    expect(adapter).toHaveBeenCalledTimes(3);
    expect(result.status).toBe(200);
    expect(result.body).toBe('{"data":{"viewer":{"id":"1"}}}');
    expect(result.headers?.['x-trace']).toBe('ok');
  });

  it('returns final 503 response cleanly after exhausting query retries and throws network error after exhausted ECONNRESET', async () => {
    const { adapter, client } = createMockClient(async (config) => ({
      status: 503,
      statusText: 'Service Unavailable',
      headers: {},
      data: 'Upstream overloaded',
      config,
    }));

    const transport = new HttpTransport({
      axiosInstance: client,
      maxRetries: 2,
      baseRetryDelayMs: 0,
    });

    const result = await transport.send(createGraphRequest({ kind: 'query' }), createSessionContext());
    expect(adapter).toHaveBeenCalledTimes(3);
    expect(result.status).toBe(503);
    expect(result.body).toBe('Upstream overloaded');

    const failMock = createMockClient(async (config) => {
      throw makeAxiosError('reset loop', 'ECONNRESET', config);
    });
    const failTransport = new HttpTransport({
      axiosInstance: failMock.client,
      maxRetries: 2,
      baseRetryDelayMs: 0,
    });
    const err = await catchMetaGraphError(
      failTransport.send(createGraphRequest({ kind: 'query' }), createSessionContext()),
    );
    expect(err.category).toBe('network');
    expect(err.retryable).toBe(true);
    expect(failMock.adapter).toHaveBeenCalledTimes(3);
  });

  it('NEVER retries ECONNRESET, ETIMEDOUT, or HTTP 503 for mutations (Review Focus #2)', async () => {
    const context = createSessionContext();
    const mutationRequest = createGraphRequest({
      operationKey: 'posts.create',
      friendlyName: 'StoryCreateMutation',
      kind: 'mutation',
    });

    const resetMock = createMockClient(async (config) => {
      throw makeAxiosError('reset', 'ECONNRESET', config);
    });
    const resetTransport = new HttpTransport({
      axiosInstance: resetMock.client,
      maxRetries: 3,
      baseRetryDelayMs: 0,
    });
    const resetErr = await catchMetaGraphError(resetTransport.send(mutationRequest, context));
    expect(resetErr.category).toBe('network');
    expect(resetMock.adapter).toHaveBeenCalledTimes(1);

    const timeoutMock = createMockClient(async (config) => {
      throw makeAxiosError('timed out', 'ETIMEDOUT', config);
    });
    const timeoutTransport = new HttpTransport({
      axiosInstance: timeoutMock.client,
      maxRetries: 3,
      baseRetryDelayMs: 0,
    });
    const timeoutErr = await catchMetaGraphError(timeoutTransport.send(mutationRequest, context));
    expect(timeoutErr.category).toBe('network');
    expect(timeoutMock.adapter).toHaveBeenCalledTimes(1);

    const statusMock = createMockClient(async (config) => ({
      status: 503,
      statusText: 'Service Unavailable',
      headers: {},
      data: 'Unavailable',
      config,
    }));
    const statusTransport = new HttpTransport({
      axiosInstance: statusMock.client,
      maxRetries: 3,
      baseRetryDelayMs: 0,
    });
    const statusRes = await statusTransport.send(mutationRequest, context);
    expect(statusRes.status).toBe(503);
    expect(statusMock.adapter).toHaveBeenCalledTimes(1);
  });

  it('fetchPage returns status, html, setCookies array, and finalUrl, and honors AbortSignal', async () => {
    const cookieHeader = `${DEFAULT_WIRE_PROFILE.cookies.userId}=100`;
    let capturedFetchConfig: InternalAxiosRequestConfig | undefined;
    const { adapter, client } = createMockClient(async (config) => {
      capturedFetchConfig = config;
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders({
          'set-cookie': ['xs=new_sec; Path=/; HttpOnly', 'fr=abc; Path=/'],
        }),
        data: '<html><body>ok</body></html>',
        config,
        request: {
          res: {
            responseUrl: 'https://example.test/home',
          },
        },
      };
    });

    const transport = new HttpTransport({ axiosInstance: client });
    const page = await transport.fetchPage('https://example.test/', cookieHeader);

    expect(page.status).toBe(200);
    expect(page.html).toBe('<html><body>ok</body></html>');
    expect(page.setCookies).toEqual(['xs=new_sec; Path=/; HttpOnly', 'fr=abc; Path=/']);
    expect(page.finalUrl).toBe('https://example.test/home');
    assertValidOutgoingHeaders(capturedFetchConfig?.headers ?? {});
    expect(getHeaderCaseInsensitive(capturedFetchConfig?.headers ?? {}, 'sec-ch-ua')).toBe(
      DEFAULT_WIRE_PROFILE.headers.secChUa,
    );
    expect(getHeaderCaseInsensitive(capturedFetchConfig?.headers ?? {}, 'sec-ch-ua-mobile')).toBe(
      DEFAULT_WIRE_PROFILE.headers.secChUaMobile,
    );
    expect(getHeaderCaseInsensitive(capturedFetchConfig?.headers ?? {}, 'sec-ch-ua-platform')).toBe(
      DEFAULT_WIRE_PROFILE.headers.secChUaPlatform,
    );

    const ac = new AbortController();
    ac.abort();
    const abortedSendErr = await catchMetaGraphError(
      transport.send(createGraphRequest(), createSessionContext(), ac.signal),
    );
    expect(abortedSendErr.category).toBe('aborted');
    const abortedFetchErr = await catchMetaGraphError(
      transport.fetchPage('https://example.test/', cookieHeader, ac.signal),
    );
    expect(abortedFetchErr.category).toBe('aborted');
    expect(adapter).toHaveBeenCalledTimes(1);
  });

  it('passes bounded maxDelayMs and jitterRatio to withRetry for query retries', async () => {
    const retrySpy = vi.spyOn(retryModule, 'withRetry');
    const { client } = createMockClient(async (config) => ({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: '{"data":{"ok":true}}',
      config,
    }));
    const transport = new HttpTransport({ axiosInstance: client });
    await transport.send(createGraphRequest({ kind: 'query' }), createSessionContext());

    expect(retrySpy).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({
        maxDelayMs: 5_000,
        jitterRatio: 0.2,
      }),
    );
  });
});
