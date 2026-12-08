import { describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { mergeWireProfile } from '../../src/core/protocol/wire-profile.js';
import type { Logger, PageDriver } from '../../src/core/transport/contracts.js';
import { LiveDiscovery } from '../../src/registry/live-discovery.js';
import type { ResolvedOperation } from '../../src/registry/types.js';

function createSpec(overrides?: Partial<ResolvedOperation>): ResolvedOperation {
  return {
    key: 'posts.create',
    source: 'bundled',
    friendlyName: 'ExamplePostCreateMutation',
    kind: 'mutation',
    docId: '111222333',
    channel: 'web',
    transport: 'any',
    browserStrategy: 'xhr',
    moduleHint: 'ExamplePostCreateMutation.graphql',
    entrypointHints: ['ExampleComposerRoot'],
    ...overrides,
  };
}

function createLoggerMock(): Logger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}

function createDeferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
} {
  let resolveFn: ((value: T) => void) | undefined;
  let rejectFn: ((reason?: unknown) => void) | undefined;
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: (value: T) => resolveFn?.(value),
    reject: (reason?: unknown) => rejectFn?.(reason),
  };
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

describe('LiveDiscovery', () => {
  it('extracts valid numeric docId, filters relay-prefixed scalar flags, and cleans argumentNames', async () => {
    const profile = mergeWireProfile({ relayFlagPrefix: '__relay_flag__' });
    const logger = createLoggerMock();
    const evaluateCalls: Array<{ script: string; args: readonly unknown[] | undefined }> = [];
    const providedVariables = Object.create(null) as Record<string, unknown>;
    providedVariables['__relay_flag__alpha'] = true;
    providedVariables['__relay_flag__count'] = 7;
    providedVariables['__relay_flag__label'] = 'v2';
    providedVariables['__relay_flag__empty'] = null;
    providedVariables['__relay_flag__nested'] = { illegal: true };
    providedVariables['__relay_flag__nan'] = Number.NaN;
    providedVariables['other_key'] = 'filtered';
    Object.defineProperty(providedVariables, 'constructor', { value: 'evil', enumerable: true });

    const page: PageDriver = {
      evaluate: vi.fn(async (script: string, args?: readonly unknown[]) => {
        evaluateCalls.push({ script, args });
        return {
          found: true,
          docId: '987654321',
          providedVariables,
          argumentNames: ['input', '', 123, 'count', 'constructor', '__proto__'],
        };
      }) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };

    const discovery = new LiveDiscovery({ page, profile, logger, timeoutMs: 4500 });
    const patch = await discovery.discover('posts.create', createSpec());

    expect(evaluateCalls).toHaveLength(1);
    expect(evaluateCalls[0]?.script).toContain('__relay_flag__');
    expect(evaluateCalls[0]?.args).toEqual([
      {
        friendlyName: 'ExamplePostCreateMutation',
        kind: 'mutation',
        moduleHint: 'ExamplePostCreateMutation.graphql',
        entrypointHints: ['ExampleComposerRoot'],
        timeoutMs: 4500,
      },
    ]);
    expect(patch).toEqual({
      docId: '987654321',
      providedVariables: {
        __relay_flag__alpha: true,
        __relay_flag__count: 7,
        __relay_flag__label: 'v2',
        __relay_flag__empty: null,
      },
      argumentNames: ['input', 'count'],
    });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('deduplicates 10 concurrent discover calls for the same operationKey via SingleFlight (Review Focus #5)', async () => {
    const gate = createDeferred<unknown>();
    const page: PageDriver = {
      evaluate: vi.fn(async () => gate.promise) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };

    const discovery = new LiveDiscovery({ page });
    const spec = createSpec();
    const pending = Array.from({ length: 10 }, () => discovery.discover('posts.create', spec));

    await Promise.resolve();
    expect(page.evaluate).toHaveBeenCalledTimes(1);

    gate.resolve({
      found: true,
      docId: '555666777',
      providedVariables: { __relay_internal__pv__enabled: true },
      argumentNames: ['input'],
    });

    const patches = await Promise.all(pending);
    expect(page.evaluate).toHaveBeenCalledTimes(1);
    for (const patch of patches) {
      expect(patch).toEqual({
        docId: '555666777',
        providedVariables: { __relay_internal__pv__enabled: true },
        argumentNames: ['input'],
      });
    }

    const nextPatch = await discovery.discover('posts.create', spec);
    expect(page.evaluate).toHaveBeenCalledTimes(2);
    expect(nextPatch?.docId).toBe('555666777');
  });

  it('returns null and logs warning on { found: false }, invalid docId, or non-abort evaluate errors', async () => {
    const logger = createLoggerMock();
    const evaluateMock = vi
      .fn()
      .mockResolvedValueOnce({ found: false, reason: 'Module not loaded' })
      .mockResolvedValueOnce({ found: true, docId: 'abc-not-digits' })
      .mockRejectedValueOnce(new Error('Target page crashed'));

    const page: PageDriver = {
      evaluate: evaluateMock as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };

    const discovery = new LiveDiscovery({ page, logger });
    const spec = createSpec();

    expect(await discovery.discover('posts.create', spec)).toBeNull();
    expect(await discovery.discover('posts.create', spec)).toBeNull();
    expect(await discovery.discover('posts.create', spec)).toBeNull();

    expect(logger.warn).toHaveBeenCalledTimes(3);
    expect(logger.warn).toHaveBeenNthCalledWith(1, '[metagraph:discovery] Operation discovery unavailable', {
      operationKey: 'posts.create',
      reason: 'Module not loaded',
    });
    expect(logger.warn).toHaveBeenNthCalledWith(3, '[metagraph:discovery] Operation discovery unavailable', {
      operationKey: 'posts.create',
      reason: 'Target page crashed',
    });
  });

  it('throws MetaGraphError(aborted) when AbortSignal is already aborted or aborts mid-probe without leaking rejections', async () => {
    const preAborted = new AbortController();
    preAborted.abort();

    const gate = createDeferred<unknown>();
    const page: PageDriver = {
      evaluate: vi.fn(async () => gate.promise) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };

    const discovery = new LiveDiscovery({ page });
    const spec = createSpec();

    const preErr = await catchMetaGraphError(discovery.discover('posts.create', spec, preAborted.signal));
    expect(preErr.category).toBe('aborted');
    expect(page.evaluate).not.toHaveBeenCalled();

    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = discovery.discover('posts.create', spec, ac1.signal);
    const p2 = discovery.discover('posts.create', spec, ac2.signal);

    ac1.abort();
    const midErr = await catchMetaGraphError(p1);
    expect(midErr.category).toBe('aborted');

    gate.resolve({ found: true, docId: '444555666' });
    expect(await p2).toEqual({ docId: '444555666' });

    const ac3 = new AbortController();
    const lateRejectGate = createDeferred<unknown>();
    const rejectPage: PageDriver = {
      evaluate: vi.fn(async () => lateRejectGate.promise) as unknown as PageDriver['evaluate'],
      cookies: vi.fn(async () => []),
    };
    const rejectDiscovery = new LiveDiscovery({ page: rejectPage });
    const pendingReject = rejectDiscovery.discover('posts.create', spec, ac3.signal);
    ac3.abort();
    const abortErr = await catchMetaGraphError(pendingReject);
    expect(abortErr.category).toBe('aborted');

    lateRejectGate.reject(new Error('Late evaluation failure after abort'));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
});
