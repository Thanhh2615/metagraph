import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../src/core/protocol/wire-profile.js';
import type { SessionContext } from '../../src/core/session/session-store.js';
import { buildSyntheticTokens } from '../../src/core/session/token-extractor.js';
import {
  buildDiscoveryScript,
  buildRelayDispatchScript,
  buildTokenHarvestScript,
  buildXhrDispatchScript,
} from '../../src/core/transport/browser-scripts.js';
import { BrowserTransport } from '../../src/core/transport/browser-transport.js';
import type { GraphRequest, PageCookie, PageDriver } from '../../src/core/transport/contracts.js';

function createSessionContext(): SessionContext {
  return {
    channel: 'web',
    userId: '10001',
    activeActorId: '20002',
    anonymous: false,
    cookieHeader: `${DEFAULT_WIRE_PROFILE.cookies.userId}=10001`,
    tokens: buildSyntheticTokens(
      {
        csrfToken: 'CSRF_TOK',
        lsdToken: 'LSD_TOK',
        rev: '1019000111',
      },
      1_700_000_000_000,
    ),
  };
}

function createGraphRequest(overrides?: Partial<GraphRequest>): GraphRequest {
  return {
    operationKey: 'posts.create',
    friendlyName: 'StoryCreateMutation',
    kind: 'mutation',
    docId: '555666777',
    channel: 'web',
    variables: { secretMessage: 'DO_NOT_INTERPOLATE_ME_12345' },
    ...overrides,
  };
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

function invokeScriptExpression<T>(script: string, ...args: unknown[]): Promise<T> {
  const factory = new Function(`return (${script});`) as () => (
    ...callArgs: unknown[]
  ) => Promise<T> | T;
  return Promise.resolve(factory()(...args));
}

function withMockBrowserGlobals(
  mockWindow: unknown,
  extraGlobals: Record<string, unknown>,
  run: () => Promise<void>,
): Promise<void> {
  const g = globalThis as Record<string, unknown>;
  const prevWindow = g['window'];
  const prevExtras = new Map<string, unknown>();
  g['window'] = mockWindow;
  for (const [k, v] of Object.entries(extraGlobals)) {
    prevExtras.set(k, g[k]);
    g[k] = v;
  }
  return run().finally(() => {
    if (prevWindow === undefined) {
      delete g['window'];
    } else {
      g['window'] = prevWindow;
    }
    for (const [k, prev] of prevExtras.entries()) {
      if (prev === undefined) {
        delete g[k];
      } else {
        g[k] = prev;
      }
    }
  });
}

describe('browser-scripts', () => {
  it('validates all 4 scripts with new Function(script) and contains zero base64 obfuscation', () => {
    const scripts = [
      buildXhrDispatchScript(DEFAULT_WIRE_PROFILE),
      buildRelayDispatchScript(DEFAULT_WIRE_PROFILE),
      buildTokenHarvestScript(DEFAULT_WIRE_PROFILE),
      buildDiscoveryScript(DEFAULT_WIRE_PROFILE),
    ];

    for (const script of scripts) {
      expect(() => new Function(script)).not.toThrow();
      expect(script).not.toMatch(/\batob\s*\(/);
      expect(script).not.toMatch(/decodeBase64/i);
    }
  });

  it('executes XHR and Relay dispatch scripts cleanly against mocked browser globals', async () => {
    const sentRequests: Array<{
      method: string;
      url: string;
      headers: Record<string, string>;
      body: string;
    }> = [];

    class FakeXmlHttpRequest {
      withCredentials = false;
      timeout = 0;
      status = 200;
      responseText = '{"data":{"ok":true}}';
      responseURL = 'https://example.test/api/graphql/';
      onload: (() => void) | null = null;
      private method = '';
      private targetUrl = '';
      private headers: Record<string, string> = {};

      open(method: string, url: string): void {
        this.method = method;
        this.targetUrl = url;
      }
      setRequestHeader(name: string, value: string): void {
        this.headers[name] = value;
      }
      send(body: string): void {
        sentRequests.push({
          method: this.method,
          url: this.targetUrl,
          headers: this.headers,
          body,
        });
        this.onload?.();
      }
    }

    const modules = DEFAULT_WIRE_PROFILE.runtimeModules;
    const executeMock = vi.fn(() => ({
      subscribe: (observer: { next: (v: unknown) => void; complete: () => void }) => {
        observer.next({ data: { relayOk: true } });
        observer.complete();
        return { unsubscribe: vi.fn() };
      },
    }));

    const mockWindow = {
      location: { href: 'https://example.test/feed' },
      require: (name: string): unknown => {
        if (name === modules.csrfToken) return { getToken: () => 'PAGE_CSRF' };
        if (name === modules.lsd) return { token: 'PAGE_LSD' };
        if (name === modules.relayEnvironment) return { getNetwork: () => ({ execute: executeMock }) };
        return undefined;
      },
    };

    await withMockBrowserGlobals(mockWindow, { XMLHttpRequest: FakeXmlHttpRequest }, async () => {
      const xhrScript = buildXhrDispatchScript(DEFAULT_WIRE_PROFILE);
      const xhrResult = await invokeScriptExpression<Record<string, unknown>>(xhrScript, {
        url: DEFAULT_WIRE_PROFILE.paths.graphql,
        friendlyName: 'SampleQuery',
        docId: '112233',
        callerClass: 'RelayModern',
        variables: { limit: 5 },
        fallbackTokens: { actorId: '200', userId: '100', reqCounter: '2' },
        timeoutMs: 5_000,
      });

      expect(xhrResult['status']).toBe(200);
      expect(xhrResult['body']).toBe('{"data":{"ok":true}}');
      expect(sentRequests).toHaveLength(1);
      const sent = sentRequests[0];
      expect(sent?.headers[DEFAULT_WIRE_PROFILE.headers.friendlyName]).toBe('SampleQuery');
      const sentForm = new URLSearchParams(sent?.body ?? '');
      expect(sentForm.get(DEFAULT_WIRE_PROFILE.formKeys.csrfToken)).toBe('PAGE_CSRF');
      expect(sentForm.get(DEFAULT_WIRE_PROFILE.formKeys.docId)).toBe('112233');

      const relayScript = buildRelayDispatchScript(DEFAULT_WIRE_PROFILE);
      const relayResult = await invokeScriptExpression<Record<string, unknown>>(relayScript, {
        friendlyName: 'SampleQuery',
        kind: 'query',
        docId: '112233',
        variables: { limit: 5 },
        timeoutMs: 5_000,
      });
      expect(relayResult).toEqual({
        status: 200,
        body: { data: { relayOk: true } },
        finalUrl: 'https://example.test/feed',
      });
      expect(executeMock).toHaveBeenCalledTimes(1);
    });
  });

  it('harvests live tokens from window.require safely with per-module try/catch', async () => {
    const modules = DEFAULT_WIRE_PROFILE.runtimeModules;
    const mockWindow = {
      require: (name: string): unknown => {
        if (name === modules.csrfToken) {
          throw new Error('CSRF module temporarily unavailable');
        }
        if (name === modules.csrfInitial) {
          return { token: 'LIVE_CSRF', async_get_token: 'LIVE_ALT' };
        }
        if (name === modules.lsd) {
          return { token: 'LIVE_LSD' };
        }
        if (name === modules.siteData) {
          return {
            server_revision: 1020000111,
            __spin_r: 1020000111,
            __spin_b: 'trunk',
            __spin_t: 1700000200,
            haste_session: '20002.HYP:test',
            hsi: '7400000000000000009',
          };
        }
        return undefined;
      },
    };

    await withMockBrowserGlobals(mockWindow, {}, async () => {
      const script = buildTokenHarvestScript(DEFAULT_WIRE_PROFILE);
      const tokens = await invokeScriptExpression<Record<string, unknown>>(script);
      expect(tokens['csrfToken']).toBe('LIVE_CSRF');
      expect(tokens['csrfTokenAlt']).toBe('LIVE_ALT');
      expect(tokens['lsdToken']).toBe('LIVE_LSD');
      expect(tokens['rev']).toBe('1020000111');
      expect(tokens['hsi']).toBe('7400000000000000009');
    });
  });

  it('buildDiscoveryScript loads via Bootloader when missing and always removes handle on resolve, sync callback, or timeout (Ruling #2)', async () => {
    const modules = DEFAULT_WIRE_PROFILE.runtimeModules;
    const relayPrefix = DEFAULT_WIRE_PROFILE.relayFlagPrefix;
    const removeSpyResolve = vi.fn();
    const removeSpySync = vi.fn();
    const removeSpyTimeout = vi.fn();
    let loadedMap: Record<string, unknown> = {};

    const mockWindow = {
      require: (name: string): unknown => {
        if (name === modules.bootloader) {
          return {
            loadModules: (
              hints: string[],
              callback: () => void,
            ): { remove: () => void } => {
              if (hints.includes('TriggerTimeoutEntrypoint')) {
                return { remove: removeSpyTimeout };
              }
              if (hints.includes('SyncEntrypoint')) {
                loadedMap['SyncQuery$Parameters'] = {
                  kind: 'PreloadableConcreteRequest',
                  params: {
                    id: '998877',
                    name: 'SyncQuery',
                    operationKind: 'query',
                    providedVariables: { [`${relayPrefix}flag_sync`]: { get: () => 'on' } },
                  },
                };
                callback();
                return { remove: removeSpySync };
              }
              loadedMap['FeedListQuery.graphql'] = {
                kind: 'Request',
                params: {
                  id: '4455667788',
                  name: 'FeedListQuery',
                  operationKind: 'query',
                  providedVariables: {
                    [`${relayPrefix}flag_a`]: { get: () => true },
                    [`${relayPrefix}flag_b`]: { get: () => 42 },
                  },
                },
                operation: {
                  argumentDefinitions: [
                    { name: 'count', kind: 'LocalArgument' },
                    { name: `${relayPrefix}flag_a`, kind: 'LocalArgument' },
                    { name: 'rootVar', kind: 'RootArgument' },
                  ],
                },
              };
              setTimeout(callback, 0);
              return { remove: removeSpyResolve };
            },
          };
        }
        return loadedMap[name];
      },
    };

    await withMockBrowserGlobals(mockWindow, {}, async () => {
      const script = buildDiscoveryScript(DEFAULT_WIRE_PROFILE);
      const resolved = await invokeScriptExpression<Record<string, unknown>>(script, {
        friendlyName: 'FeedListQuery',
        kind: 'query',
        entrypointHints: ['FeedEntrypoint'],
        timeoutMs: 1_000,
      });

      expect(resolved).toEqual({
        found: true,
        docId: '4455667788',
        providedVariables: {
          [`${relayPrefix}flag_a`]: true,
          [`${relayPrefix}flag_b`]: 42,
        },
        argumentNames: ['count'],
      });
      expect(removeSpyResolve).toHaveBeenCalledTimes(1);

      loadedMap = {};
      const syncResolved = await invokeScriptExpression<Record<string, unknown>>(script, {
        friendlyName: 'SyncQuery',
        kind: 'query',
        entrypointHints: ['SyncEntrypoint'],
        timeoutMs: 1_000,
      });
      expect(syncResolved).toEqual({
        found: true,
        docId: '998877',
        providedVariables: { [`${relayPrefix}flag_sync`]: 'on' },
      });
      expect(removeSpySync).toHaveBeenCalledTimes(1);

      loadedMap = {};
      const timedOut = await invokeScriptExpression<Record<string, unknown>>(script, {
        friendlyName: 'MissingQuery',
        kind: 'query',
        entrypointHints: ['TriggerTimeoutEntrypoint'],
        timeoutMs: 20,
      });

      expect(timedOut['found']).toBe(false);
      expect(typeof timedOut['reason']).toBe('string');
      expect(removeSpyTimeout).toHaveBeenCalledTimes(1);
    });
  });
});

describe('BrowserTransport', () => {
  it('passes parameters via args array without interpolating user variables into script source', async () => {
    const evaluateCalls: Array<{ script: string; args: readonly unknown[] | undefined }> = [];
    const page: PageDriver = {
      evaluate: vi.fn(async (script: string, args?: readonly unknown[]) => {
        evaluateCalls.push({ script, args });
        return {
          status: 200,
          body: '{"data":{"ok":true}}',
          finalUrl: 'https://example.test/',
        };
      }) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };

    const transport = new BrowserTransport({ page });
    const request = createGraphRequest();
    const res = await transport.send(request, createSessionContext());

    expect(res.status).toBe(200);
    expect(evaluateCalls).toHaveLength(1);
    const call = evaluateCalls[0];
    expect(call?.script).not.toContain('DO_NOT_INTERPOLATE_ME_12345');
    expect(call?.script).not.toContain('StoryCreateMutation');
    expect(call?.script).toContain('XMLHttpRequest');
    expect(call?.args).toHaveLength(1);
    const passedArg = call?.args?.[0] as Record<string, unknown>;
    expect(passedArg['friendlyName']).toBe('StoryCreateMutation');
    expect(passedArg['docId']).toBe('555666777');
    expect(passedArg['variables']).toEqual({ secretMessage: 'DO_NOT_INTERPOLATE_ME_12345' });
  });

  it('dispatches relay script when browserStrategy is relay and rejects malformed responses', async () => {
    let capturedScript = '';
    const page: PageDriver = {
      evaluate: vi.fn(async (script: string) => {
        capturedScript = script;
        return {
          status: 200,
          body: { data: { viewer: { id: '1' } } },
          finalUrl: 'https://example.test/',
        };
      }) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };

    const transport = new BrowserTransport({ page });
    const res = await transport.send(
      createGraphRequest({ browserStrategy: 'relay', kind: 'query' }),
      createSessionContext(),
    );

    expect(capturedScript).toContain(DEFAULT_WIRE_PROFILE.runtimeModules.relayEnvironment);
    expect(capturedScript).toContain('getNetwork');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ data: { viewer: { id: '1' } } });

    const brokenPage: PageDriver = {
      evaluate: vi.fn(async () => ({ status: 'not-a-number' })) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const brokenTransport = new BrowserTransport({ page: brokenPage });
    const parseErr = await catchMetaGraphError(
      brokenTransport.send(createGraphRequest(), createSessionContext()),
    );
    expect(parseErr.category).toBe('parse');
  });

  it('throws MetaGraphError(aborted) when AbortSignal is aborted before or during evaluation', async () => {
    const page: PageDriver = {
      evaluate: vi.fn(() => new Promise(() => {})) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const transport = new BrowserTransport({ page });
    const preAborted = new AbortController();
    preAborted.abort();

    const err = await catchMetaGraphError(
      transport.send(createGraphRequest(), createSessionContext(), preAborted.signal),
    );
    expect(err.category).toBe('aborted');
    expect(page.evaluate).not.toHaveBeenCalled();

    const harvestErr = await catchMetaGraphError(transport.harvestSession(preAborted.signal));
    expect(harvestErr.category).toBe('aborted');
    expect(page.cookies).not.toHaveBeenCalled();

    const midFlight = new AbortController();
    const pendingSend = transport.send(createGraphRequest(), createSessionContext(), midFlight.signal);
    midFlight.abort();
    const midErr = await catchMetaGraphError(pendingSend);
    expect(midErr.category).toBe('aborted');
  });

  it('harvestSession combines page.cookies and page.evaluate token harvest', async () => {
    const fakeCookies: PageCookie[] = [
      { name: DEFAULT_WIRE_PROFILE.cookies.userId, value: '10001' },
    ];
    const page: PageDriver = {
      evaluate: vi.fn(async () => ({ csrfToken: 'HARVESTED_CSRF', lsdToken: 'HARVESTED_LSD' })) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => fakeCookies),
    };

    const transport = new BrowserTransport({ page });
    const harvested = await transport.harvestSession();

    expect(page.cookies).toHaveBeenCalledWith([DEFAULT_WIRE_PROFILE.origins.web]);
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    expect(harvested.cookies).toEqual(fakeCookies);
    expect(harvested.tokens).toEqual({
      csrfToken: 'HARVESTED_CSRF',
      lsdToken: 'HARVESTED_LSD',
    });

    await transport.harvestSession(undefined, 'business');
    expect(page.cookies).toHaveBeenLastCalledWith([
      DEFAULT_WIRE_PROFILE.origins.business,
      DEFAULT_WIRE_PROFILE.origins.web,
    ]);
  });

  it('isolates anonymous browser XHR, prefers payload actorId when authenticated, and rejects anonymous relay', async () => {
    const requests: Array<{ withCredentials: boolean; body: string }> = [];
    class InspectXmlHttpRequest {
      withCredentials = true;
      timeout = 0;
      status = 200;
      responseText = '{"data":{"ok":true}}';
      responseURL = 'https://example.test/api/graphql/';
      onload: (() => void) | null = null;
      open(): void {}
      setRequestHeader(): void {}
      send(body: string): void {
        requests.push({ withCredentials: this.withCredentials, body });
        this.onload?.();
      }
    }

    const modules = DEFAULT_WIRE_PROFILE.runtimeModules;
    const mockWindow = {
      location: { href: 'https://example.test/home' },
      require: (name: string): unknown => {
        if (name === modules.csrfToken) return { getToken: () => 'PAGE_SECRET_CSRF' };
        if (name === modules.lsd) return { token: 'PAGE_LSD' };
        if (name === modules.currentUser) return { getAccountID: () => '999', getID: () => '999' };
        return undefined;
      },
    };

    await withMockBrowserGlobals(mockWindow, { XMLHttpRequest: InspectXmlHttpRequest }, async () => {
      const xhrScript = buildXhrDispatchScript(DEFAULT_WIRE_PROFILE);
      await invokeScriptExpression(xhrScript, {
        url: DEFAULT_WIRE_PROFILE.paths.graphql,
        friendlyName: 'AnonQuery',
        callerClass: 'RelayModern',
        anonymous: true,
        variables: {},
        fallbackTokens: { actorId: '0', userId: '0', lsdToken: 'ANON_LSD', reqCounter: '1' },
      });
      expect(requests[0]?.withCredentials).toBe(false);
      const anonParams = new URLSearchParams(requests[0]?.body ?? '');
      expect(anonParams.get(DEFAULT_WIRE_PROFILE.formKeys.csrfToken)).toBeNull();
      expect(anonParams.get(DEFAULT_WIRE_PROFILE.formKeys.actorId)).toBe('0');
      expect(anonParams.get(DEFAULT_WIRE_PROFILE.formKeys.userId)).toBe('0');

      await invokeScriptExpression(xhrScript, {
        url: DEFAULT_WIRE_PROFILE.paths.graphql,
        friendlyName: 'AuthQuery',
        callerClass: 'RelayModern',
        anonymous: false,
        variables: {},
        fallbackTokens: { actorId: '300', userId: '100', csrfToken: 'FALLBACK_CSRF', lsdToken: 'FALLBACK_LSD', reqCounter: '1' },
      });
      expect(requests[1]?.withCredentials).toBe(true);
      const authParams = new URLSearchParams(requests[1]?.body ?? '');
      expect(authParams.get(DEFAULT_WIRE_PROFILE.formKeys.actorId)).toBe('300');
      expect(authParams.get(DEFAULT_WIRE_PROFILE.formKeys.userId)).toBe('100');
    });

    const page: PageDriver = { evaluate: vi.fn(), cookies: vi.fn(async () => []) };
    const transport = new BrowserTransport({ page, timeoutMs: 12_345 });
    const relayErr = await catchMetaGraphError(
      transport.send(
        createGraphRequest({ browserStrategy: 'relay', kind: 'query' }),
        { ...createSessionContext(), anonymous: true, cookieHeader: '', userId: '0', activeActorId: '0' },
      ),
    );
    expect(relayErr.category).toBe('validation');
    expect(page.evaluate).not.toHaveBeenCalled();

    const evalPage: PageDriver = {
      evaluate: vi.fn(async () => ({ status: 200, body: '{}' })) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const customTimeoutTransport = new BrowserTransport({ page: evalPage, timeoutMs: 12_345 });
    await customTimeoutTransport.send(createGraphRequest({ timeoutMs: -5 }), createSessionContext());
    const callArgs = vi.mocked(evalPage.evaluate).mock.calls[0]?.[1] as readonly [Record<string, unknown>];
    expect(callArgs[0]['timeoutMs']).toBe(12_345);
  });

  it('catches synchronous csrf/CurrentUser getters and Relay subscribe throws without timer leaks', async () => {
    const modules = DEFAULT_WIRE_PROFILE.runtimeModules;
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const mockWindow = {
      location: { href: 'https://example.test/feed' },
      require: (name: string): unknown => {
        if (name === modules.csrfToken) return { getToken: () => { throw new Error('csrf boom'); }, token: 'SAFE_TOK' };
        if (name === modules.currentUser) return { getAccountID: () => { throw new Error('acct boom'); }, getID: () => { throw new Error('id boom'); } };
        if (name === modules.relayEnvironment) {
          return {
            getNetwork: () => ({
              execute: () => ({
                subscribe: () => {
                  throw new Error('subscribe boom');
                },
              }),
            }),
          };
        }
        return undefined;
      },
    };

    await withMockBrowserGlobals(mockWindow, {}, async () => {
      const tokens = await invokeScriptExpression<Record<string, unknown>>(buildTokenHarvestScript(DEFAULT_WIRE_PROFILE));
      expect(tokens['csrfToken']).toBe('SAFE_TOK');

      await expect(
        invokeScriptExpression(buildRelayDispatchScript(DEFAULT_WIRE_PROFILE), {
          friendlyName: 'BoomQuery',
          kind: 'query',
          docId: '1',
          timeoutMs: 5_000,
        }),
      ).rejects.toThrow('subscribe boom');
      expect(clearSpy).toHaveBeenCalled();
    });
  });
});
