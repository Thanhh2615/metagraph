import axios, { AxiosHeaders, type AxiosAdapter } from 'axios';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import { SessionStore, type SessionFetcher } from '../../src/core/session/session-store.js';
import type { GraphRequest, PageDriver, TransportAdapter } from '../../src/core/transport/contracts.js';
import { GraphExecutor } from '../../src/core/transport/graph-executor.js';
import { createMetaGraph } from '../../src/index.js';
import { LiveDiscovery } from '../../src/registry/live-discovery.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { RegistryBundle } from '../../src/registry/types.js';

const USER_COOKIE = DEFAULT_WIRE_PROFILE.cookies.userId;

function createBundle(): RegistryBundle {
  return {
    presets: { base: { __relay_internal__pv__baseFlag: true } },
    operations: {
      'feed.viewer': {
        friendlyName: 'ExampleViewerQuery',
        kind: 'query',
        docId: '1001',
        flagPresets: ['base'],
        flagOverrides: { __relay_internal__pv__opFlag: 2 },
        defaults: { count: 10 },
        responsePaths: ['data.viewer.actor'],
      },
      'posts.create': {
        friendlyName: 'ExamplePostCreateMutation',
        kind: 'mutation',
        docId: '2001',
        fallbackDocIds: ['2001', '2002', '2002', '2003', '2004'],
        moduleHint: 'ExamplePostCreateMutation.graphql',
        entrypointHints: ['ExampleComposerRoot'],
        responsePaths: ['data.postCreate.post'],
      },
      'browser.only': {
        friendlyName: 'ExampleBrowserOnlyQuery',
        kind: 'query',
        docId: '3001',
        transport: 'browser',
        browserStrategy: 'relay',
      },
    },
  };
}

function createSession(fetcher?: SessionFetcher): SessionStore {
  const defaultFetcher: SessionFetcher = async () => ({
    tokens: { csrfToken: 'CSRF_TOK', lsdToken: 'LSD_TOK' },
  });
  return new SessionStore({ cookies: `${USER_COOKIE}=10001; xs=secret`, fetcher: fetcher ?? defaultFetcher });
}

async function catchMetaGraphError(promise: Promise<unknown>): Promise<MetaGraphError> {
  try {
    await promise;
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(MetaGraphError);
    if (error instanceof MetaGraphError) return error;
  }
  throw new Error('Expected MetaGraphError to be thrown');
}

describe('GraphExecutor', () => {
  it('merges preset flags/vars, increments reqSeq, parses @defer frames, and extracts responsePaths', async () => {
    const registry = await OperationRegistry.create({ bundled: createBundle() });
    const session = createSession();
    const requests: GraphRequest[] = [];
    const reqSeqs: number[] = [];
    const httpTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn(async (request, ctx) => {
        requests.push(request);
        reqSeqs.push(ctx.tokens.reqSeq);
        if (request.variables['miss'] === true) return { status: 200, body: { data: { other: 1 } } };
        return {
          status: 200,
          body: 'for (;;);{"data":{"viewer":null}}\n{"path":["viewer"],"data":{"actor":{"id":"42","name":"Alice"}}}',
        };
      }),
    };

    const executor = new GraphExecutor({ registry, session, httpTransport });
    const first = await executor.execute<{ id: string; name: string }>('feed.viewer', { cursor: 'c1' });
    const second = await executor.execute('feed.viewer', { count: 25, miss: true });

    expect(first).toMatchObject({ operationKey: 'feed.viewer', docId: '1001', transport: 'http', data: { id: '42', name: 'Alice' }, healed: false });
    expect(requests[0]?.variables).toEqual({ __relay_internal__pv__baseFlag: true, __relay_internal__pv__opFlag: 2, count: 10, cursor: 'c1' });
    expect(requests[1]?.variables['count']).toBe(25);
    expect(reqSeqs).toEqual([1, 2]);
    expect(second.data).toBeUndefined();
  });

  it('refreshes session strictly once on auth error and throws if retry also returns auth', async () => {
    const registry = await OperationRegistry.create({ bundled: createBundle() });
    const fetcher = vi
      .fn<SessionFetcher>()
      .mockResolvedValueOnce({ tokens: { csrfToken: 'CSRF_1', lsdToken: 'LSD_1' } })
      .mockResolvedValueOnce({ tokens: { csrfToken: 'CSRF_2', lsdToken: 'LSD_2' } });
    const httpTransport: TransportAdapter = {
      name: 'http',
      send: vi
        .fn<TransportAdapter['send']>()
        .mockResolvedValueOnce({ status: 401, body: 'Unauthorized' })
        .mockResolvedValueOnce({ status: 200, body: { data: { viewer: { actor: { id: '1' } } } } }),
    };

    const executor = new GraphExecutor({ registry, session: createSession(fetcher), httpTransport });
    const res = await executor.execute<{ id: string }>('feed.viewer');
    expect(res.data).toEqual({ id: '1' });
    expect(res.healed).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(httpTransport.send).toHaveBeenCalledTimes(2);

    const alwaysAuthTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn<TransportAdapter['send']>(async () => ({ status: 200, body: { errors: [{ code: 190, message: 'Invalid session' }] } })),
    };
    const failingFetcher = vi.fn<SessionFetcher>(async () => ({ tokens: { csrfToken: 'C', lsdToken: 'L' } }));
    const failingExecutor = new GraphExecutor({ registry, session: createSession(failingFetcher), httpTransport: alwaysAuthTransport });

    expect((await catchMetaGraphError(failingExecutor.execute('feed.viewer'))).category).toBe('auth');
    expect(alwaysAuthTransport.send).toHaveBeenCalledTimes(2);
    expect(failingFetcher).toHaveBeenCalledTimes(2);
  });

  it('promotes working fallbackDocIds on pre-execution stale_operation and caps fallback attempts', async () => {
    const registry = await OperationRegistry.create({ bundled: createBundle() });
    const sentDocIds: Array<string | undefined> = [];
    const httpTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn<TransportAdapter['send']>(async (request) => {
        sentDocIds.push(request.docId);
        if (request.docId === '2001' || request.docId === '2002') {
          return { status: 200, body: { data: null, errors: [{ message: 'PersistedQueryNotFound' }] } };
        }
        return { status: 200, body: { data: { postCreate: { post: { id: 'p99' } } } } };
      }),
    };

    const executor = new GraphExecutor({ registry, session: createSession(), httpTransport, maxFallbackDocIds: 2 });
    const healed = await executor.execute<{ id: string }>('posts.create', { input: { text: 'hi' } });
    expect(healed).toMatchObject({ healed: true, docId: '2003', data: { id: 'p99' } });

    const next = await executor.execute<{ id: string }>('posts.create', { input: { text: 'again' } });
    expect(next.healed).toBe(false);
    expect(next.docId).toBe('2003');
    expect(sentDocIds).toEqual(['2001', '2002', '2003', '2003']);
  });

  it('heals via LiveDiscovery once with stripUnknownArguments=true, skips fallbacks on schema_drift, and never loops', async () => {
    const registry = await OperationRegistry.create({ bundled: createBundle() });
    const sentRequests: GraphRequest[] = [];
    const page: PageDriver = {
      evaluate: vi.fn(async () => ({
        found: true,
        docId: '9999',
        providedVariables: { __relay_internal__pv__liveFlag: 'yes' },
        argumentNames: ['input'],
      })) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const recordSpy = vi.spyOn(registry, 'recordDiscovery');
    const httpTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn<TransportAdapter['send']>(async (req) => {
        sentRequests.push(req);
        if (req.docId !== '9999') {
          return { status: 200, body: { data: null, errors: [{ message: 'Cannot query field x on type Mutation' }] } };
        }
        return { status: 200, body: { data: { postCreate: { post: { id: 'p100' } } } } };
      }),
    };

    const executor = new GraphExecutor({ registry, session: createSession(), httpTransport, discovery: new LiveDiscovery({ page }), autoDiscover: true });
    const result = await executor.execute<{ id: string }>('posts.create', { input: { text: 'ok' }, extraArg: 'drop' });

    expect(result).toMatchObject({ healed: true, docId: '9999', data: { id: 'p100' } });
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    expect(recordSpy).toHaveBeenCalledTimes(1);
    expect(sentRequests.map((r) => r.docId)).toEqual(['2001', '9999']);
    expect(sentRequests[1]?.variables).toEqual({ __relay_internal__pv__liveFlag: 'yes', input: { text: 'ok' } });

    const alwaysDriftTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn<TransportAdapter['send']>(async () => ({ status: 200, body: { data: null, errors: [{ message: 'Cannot query field oldField on type Query' }] } })),
    };
    const page2: PageDriver = {
      evaluate: vi.fn(async () => ({ found: true, docId: '8888' })) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const executor2 = new GraphExecutor({
      registry: await OperationRegistry.create({ bundled: createBundle() }),
      session: createSession(),
      httpTransport: alwaysDriftTransport,
      discovery: new LiveDiscovery({ page: page2 }),
      autoDiscover: true,
    });

    expect((await catchMetaGraphError(executor2.execute('feed.viewer'))).category).toBe('schema_drift');
    expect(page2.evaluate).toHaveBeenCalledTimes(1);
    expect(alwaysDriftTransport.send).toHaveBeenCalledTimes(2);
  });

  it('does NOT trigger LiveDiscovery, fallbackDocIds, or retry on partial mutation data + schema error (Review Focus #2)', async () => {
    const registry = await OperationRegistry.create({ bundled: createBundle() });
    const page: PageDriver = {
      evaluate: vi.fn(async () => ({ found: true, docId: '9999' })) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const discovery = new LiveDiscovery({ page });
    const partialMutationTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn<TransportAdapter['send']>(async () => ({
        status: 200,
        body: {
          data: { postCreate: { post: { id: 'created-1' } } },
          errors: [{ message: 'Cannot query field ghostField on type Post' }],
        },
      })),
    };

    const executor = new GraphExecutor({
      registry,
      session: createSession(),
      httpTransport: partialMutationTransport,
      discovery,
      autoDiscover: true,
    });
    const err = await catchMetaGraphError(executor.execute('posts.create', { input: { text: 'hi' } }));
    expect(err.preExecution).toBe(false);
    expect(partialMutationTransport.send).toHaveBeenCalledTimes(1);
    expect(page.evaluate).not.toHaveBeenCalled();

    const networkTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn<TransportAdapter['send']>(async () => {
        throw new MetaGraphError({ category: 'network', message: 'ETIMEDOUT', retryable: true, preExecution: false });
      }),
    };
    const netExecutor = new GraphExecutor({ registry, session: createSession(), httpTransport: networkTransport, discovery });
    const netErr = await catchMetaGraphError(netExecutor.execute('posts.create'));
    expect(netErr.category).toBe('network');
    expect(networkTransport.send).toHaveBeenCalledTimes(1);
    expect(page.evaluate).not.toHaveBeenCalled();
  });

  it('routes transports per mode/spec and validates missing browserTransport or aborted signal', async () => {
    const registry = await OperationRegistry.create({ bundled: createBundle() });
    const session = createSession();
    const httpTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn(async () => ({ status: 200, body: { data: { viewer: { actor: { via: 'http' } } } } })),
    };
    const browserTransport: TransportAdapter = {
      name: 'browser',
      send: vi.fn(async () => ({ status: 200, body: { data: { ok: true } } })),
    };

    const autoNoBrowser = new GraphExecutor({ registry, session, httpTransport, mode: 'auto' });
    expect((await autoNoBrowser.execute('feed.viewer')).transport).toBe('http');
    expect((await catchMetaGraphError(autoNoBrowser.execute('browser.only'))).category).toBe('validation');

    const autoWithBrowser = new GraphExecutor({ registry, session, httpTransport, browserTransport, mode: 'auto' });
    const browserRes = await autoWithBrowser.execute<{ ok: boolean }>('browser.only');
    expect(browserRes.transport).toBe('browser');
    expect(browserRes.data).toEqual({ ok: true });

    const httpOnly = new GraphExecutor({ registry, session, httpTransport, browserTransport, mode: 'http' });
    expect((await catchMetaGraphError(httpOnly.execute('browser.only'))).category).toBe('validation');

    const ac = new AbortController();
    ac.abort();
    expect((await catchMetaGraphError(autoWithBrowser.execute('feed.viewer', {}, { signal: ac.signal }))).category).toBe('aborted');
  });

  it('wires bundled inline registry, browser harvest with HTTP fallback, and remote sync in createMetaGraph', async () => {
    const page: PageDriver = {
      cookies: vi.fn(async () => [{ name: USER_COOKIE, value: '10001' }]),
      evaluate: vi
        .fn()
        .mockResolvedValueOnce({ csrfToken: 'BROWSER_CSRF', lsdToken: 'BROWSER_LSD' })
        .mockResolvedValueOnce({ status: 200, body: '{"data":{"viewer":{"actor":{"id":"b1"}}}}' }),
    };
    const client = await createMetaGraph({
      session: { cookies: `${USER_COOKIE}=10001; xs=sec` },
      mode: 'browser',
      drivers: { page },
      registry: { bundled: createBundle() },
    });
    const browserRes = await client.execute<{ id: string }>('feed.viewer');
    expect(browserRes.transport).toBe('browser');
    expect(browserRes.data).toEqual({ id: 'b1' });

    const remoteFetcher = vi.fn(async () => ({
      status: 200,
      etag: '"v2"',
      body: JSON.stringify({ schemaVersion: 1, updatedAt: '2026-12-06T00:00:00.000Z', operations: { 'feed.viewer': { docId: '7777' } } }),
    }));
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      if (config.method?.toLowerCase() === 'get') {
        return {
          status: 200, statusText: 'OK', headers: new AxiosHeaders(), config,
          data: '<script>"CsrfInitialData",[],{"token":"HTTP_CSRF"},"LSD",[],{"token":"HTTP_LSD"}</script>',
        };
      }
      expect(String(config.data)).toContain('doc_id=7777');
      return { status: 200, statusText: 'OK', headers: new AxiosHeaders(), config, data: '{"data":{"viewer":{"actor":{"id":"h1"}}}}' };
    });
    vi.spyOn(axios, 'create').mockReturnValue(axios.create({ adapter }));

    const fallbackPage: PageDriver = {
      cookies: vi.fn(async () => []),
      evaluate: vi.fn(async () => ({})) as unknown as PageDriver['evaluate'],
    };
    const httpClient = await createMetaGraph({
      session: { cookies: `${USER_COOKIE}=10001; xs=sec` },
      drivers: { page: fallbackPage },
      registry: {
        bundled: createBundle(),
        syncOnInit: true,
        remote: { url: 'https://registry.example.test/overrides.json', fetcher: remoteFetcher },
      },
    });
    const httpRes = await httpClient.execute<{ id: string }>('feed.viewer');
    expect(remoteFetcher).toHaveBeenCalledTimes(1);
    expect(fallbackPage.evaluate).toHaveBeenCalledTimes(1);
    expect(httpRes.docId).toBe('7777');
    expect(httpRes.data).toEqual({ id: 'h1' });
  });

  it('bootstraps browser cold-start without initial session.cookies and merges harvested cookies into HTTP fetch', async () => {
    const coldPage: PageDriver = {
      cookies: vi.fn(async () => [{ name: USER_COOKIE, value: '10001' }, { name: 'xs', value: 'cold_sec' }]),
      evaluate: vi
        .fn()
        .mockResolvedValueOnce({ csrfToken: 'COLD_CSRF', lsdToken: 'COLD_LSD' })
        .mockResolvedValueOnce({ status: 200, body: '{"data":{"viewer":{"actor":{"id":"cold1"}}}}' }),
    };

    const coldClient = await createMetaGraph({
      mode: 'browser',
      drivers: { page: coldPage },
      registry: { bundled: createBundle() },
    });
    const coldRes = await coldClient.execute<{ id: string }>('feed.viewer');
    expect(coldRes.transport).toBe('browser');
    expect(coldRes.data).toEqual({ id: 'cold1' });

    let capturedGetCookie: unknown;
    const adapter = vi.fn<AxiosAdapter>(async (config) => {
      if (config.method?.toLowerCase() === 'get') {
        capturedGetCookie = config.headers instanceof AxiosHeaders ? config.headers.get('Cookie') : config.headers['Cookie'];
        return {
          status: 200,
          statusText: 'OK',
          headers: new AxiosHeaders(),
          config,
          data: '<script>"CsrfInitialData",[],{"token":"HTTP_COLD_CSRF"},"LSD",[],{"token":"HTTP_COLD_LSD"}</script>',
        };
      }
      return {
        status: 200,
        statusText: 'OK',
        headers: new AxiosHeaders(),
        config,
        data: '{"data":{"viewer":{"actor":{"id":"cold-http"}}}}',
      };
    });
    vi.spyOn(axios, 'create').mockReturnValue(axios.create({ adapter }));

    const partialPage: PageDriver = {
      cookies: vi.fn(async () => [{ name: USER_COOKIE, value: '10001' }, { name: 'xs', value: 'part_sec' }]),
      evaluate: vi.fn(async () => ({})) as unknown as PageDriver['evaluate'],
    };
    const httpFallbackClient = await createMetaGraph({
      drivers: { page: partialPage },
      registry: { bundled: createBundle() },
    });
    const mergedRes = await httpFallbackClient.execute<{ id: string }>('feed.viewer');
    expect(mergedRes.data).toEqual({ id: 'cold-http' });
    expect(String(capturedGetCookie)).toContain(`${USER_COOKIE}=10001`);
    expect(String(capturedGetCookie)).toContain('xs=part_sec');
  });

  it('deduplicates concurrent LiveDiscovery healing across 10 callers and ignores effective-preset-identical flag updates', async () => {
    const dirTarget = await mkdtemp(`${tmpdir()}/metagraph-ge-dir-`);
    try {
      const updates: string[] = [];
      const registry = await OperationRegistry.create({
        bundled: createBundle(),
        persistOverrideFile: dirTarget,
        onOperationUpdated: (evt) => updates.push(`${evt.operationKey}:${evt.nextDocId ?? ''}`),
      });

      const page: PageDriver = {
        evaluate: vi.fn(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          return {
            found: true,
            docId: '9999',
            providedVariables: { __relay_internal__pv__baseFlag: true },
            argumentNames: ['input'],
          };
        }) as unknown as PageDriver['evaluate'],
        cookies: vi.fn(async () => []),
      };
      const recordSpy = vi.spyOn(registry, 'recordDiscovery');
      const httpTransport: TransportAdapter = {
        name: 'http',
        send: vi.fn<TransportAdapter['send']>(async (req) => {
          if (req.docId !== '9999') {
            return { status: 200, body: { data: null, errors: [{ message: 'No query with id: 2001' }] } };
          }
          return { status: 200, body: { data: { postCreate: { post: { id: 'p-10' } } } } };
        }),
      };

      const executor = new GraphExecutor({
        registry,
        session: createSession(),
        httpTransport,
        discovery: new LiveDiscovery({ page }),
        autoDiscover: true,
        maxFallbackDocIds: 0,
      });

      const results = await Promise.all(
        Array.from({ length: 10 }, () => executor.execute<{ id: string }>('posts.create', { input: { text: 'hi' } })),
      );
      expect(results.every((r) => r.healed && r.docId === '9999' && r.data.id === 'p-10')).toBe(true);
      expect(page.evaluate).toHaveBeenCalledTimes(1);
      expect(recordSpy).toHaveBeenCalledTimes(1);
      expect(updates).toEqual(['posts.create:9999']);
    } finally {
      await rm(dirTarget, { recursive: true, force: true });
    }

    const samePresetPage: PageDriver = {
      evaluate: vi.fn(async () => ({
        found: true,
        docId: '1001',
        providedVariables: { __relay_internal__pv__baseFlag: true },
      })) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const driftTransport: TransportAdapter = {
      name: 'http',
      send: vi.fn<TransportAdapter['send']>(async () => ({
        status: 200,
        body: { data: null, errors: [{ message: 'Cannot query field old on type Query' }] },
      })),
    };
    const reg2 = await OperationRegistry.create({ bundled: createBundle() });
    const recordSpy2 = vi.spyOn(reg2, 'recordDiscovery');
    const exec2 = new GraphExecutor({
      registry: reg2,
      session: createSession(),
      httpTransport: driftTransport,
      discovery: new LiveDiscovery({ page: samePresetPage }),
      autoDiscover: true,
    });
    const driftErr = await catchMetaGraphError(exec2.execute('feed.viewer'));
    expect(driftErr.category).toBe('schema_drift');
    expect(recordSpy2).not.toHaveBeenCalled();
  });

  it('triggers 1-time auth refresh when HTTP 200 returns legacy numeric __ar 1357001 error', async () => {
    const registry = await OperationRegistry.create({ bundled: createBundle() });
    const fetcher = vi
      .fn<SessionFetcher>()
      .mockResolvedValueOnce({ tokens: { csrfToken: 'CSRF_1', lsdToken: 'LSD_1' } })
      .mockResolvedValueOnce({ tokens: { csrfToken: 'CSRF_2', lsdToken: 'LSD_2' } });
    const httpTransport: TransportAdapter = {
      name: 'http',
      send: vi
        .fn<TransportAdapter['send']>()
        .mockResolvedValueOnce({
          status: 200,
          body: 'for (;;);{"__ar":1,"error":1357001,"errorSummary":"Please log in","payload":null}',
        })
        .mockResolvedValueOnce({
          status: 200,
          body: { data: { viewer: { actor: { id: 'reauthed' } } } },
        }),
    };

    const executor = new GraphExecutor({ registry, session: createSession(fetcher), httpTransport });
    const res = await executor.execute<{ id: string }>('feed.viewer');
    expect(res.data).toEqual({ id: 'reauthed' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
