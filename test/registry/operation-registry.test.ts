import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import { createMetaGraph } from '../../src/index.js';
import { writeJsonAtomic } from '../../src/registry/manifest-loader.js';
import { OperationRegistry } from '../../src/registry/operation-registry.js';
import type { OperationUpdatedEvent, RegistryBundle, RemoteFetchAdapter } from '../../src/registry/types.js';
import { validateOverrideDocument } from '../../src/registry/validator.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

const SAMPLE_BUNDLE: RegistryBundle = {
  presets: {
    core: {
      __relay_internal__pv__keep: true,
      __relay_internal__pv__replace: 'bundled',
    },
  },
  operations: {
    'posts.list': {
      friendlyName: 'PostListQuery',
      kind: 'query',
      docId: '100',
      fallbackDocIds: ['200', '300'],
      flagPresets: ['core'],
      flagOverrides: { a: 1, b: 2 },
      defaults: { count: 10 },
    },
    'posts.create': {
      friendlyName: 'PostCreateMutation',
      kind: 'mutation',
      docId: '500',
    },
  },
};

describe('OperationRegistry', () => {
  it('enforces 3-layer precedence runtime > override > bundled and merges presets and maps', async () => {
    const dir = await makeTempDir('metagraph-reg3-');
    const overrideFile = join(dir, 'override.json');
    await writeJsonAtomic(overrideFile, {
      schemaVersion: 1,
      updatedAt: '2026-12-06T00:00:00.000Z',
      presets: {
        core: { __relay_internal__pv__replace: 'override' },
        extra: { __relay_internal__pv__added: 42 },
      },
      operations: {
        'posts.list': {
          docId: '200',
          flagOverrides: { b: 20, c: 30 },
        },
      },
    });

    const events: OperationUpdatedEvent[] = [];
    const registry = await OperationRegistry.create({
      bundled: SAMPLE_BUNDLE,
      overrideFile,
      onOperationUpdated: (event) => events.push(event),
      now: () => 1_700_000_000_000,
    });

    expect(registry.has('posts.list')).toBe(true);
    expect(registry.has('missing.op')).toBe(false);
    expect(registry.listKeys()).toEqual(['posts.create', 'posts.list']);
    expect(registry.getPresets()).toEqual({
      core: {
        __relay_internal__pv__keep: true,
        __relay_internal__pv__replace: 'override',
      },
      extra: {
        __relay_internal__pv__added: 42,
      },
    });

    const fromOverride = registry.resolve('posts.list');
    expect(fromOverride.source).toBe('override');
    expect(fromOverride.docId).toBe('200');
    expect(fromOverride.channel).toBe('web');
    expect(fromOverride.transport).toBe('any');
    expect(fromOverride.browserStrategy).toBe('xhr');
    expect(fromOverride.flagOverrides).toEqual({ a: 1, b: 20, c: 30 });
    expect(fromOverride.defaults).toEqual({ count: 10 });

    const patched = registry.patch('posts.list', {
      docId: '300',
      flagOverrides: { c: 300 },
    });
    expect(patched.source).toBe('runtime');
    expect(patched.docId).toBe('300');
    expect(patched.flagOverrides).toEqual({ a: 1, b: 20, c: 300 });
    expect(events).toEqual([
      {
        operationKey: 'posts.list',
        previousDocId: '200',
        nextDocId: '300',
        reason: 'patch',
        timestamp: 1_700_000_000_000,
      },
    ]);
  });

  it('throws MetaGraphError(validation) when resolving missing operationKey', async () => {
    const registry = await OperationRegistry.create({ bundled: SAMPLE_BUNDLE });
    try {
      registry.resolve('missing.op');
      expect.unreachable('Expected MetaGraphError');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(MetaGraphError);
      if (error instanceof MetaGraphError) {
        expect(error.category).toBe('validation');
        expect(error.operationKey).toBe('missing.op');
      }
    }
  });

  it('records discovery atomically to persistOverrideFile, fires callback, and exports valid OverrideDocument', async () => {
    const dir = await makeTempDir('metagraph-disc-');
    const persistOverrideFile = join(dir, 'persisted-overrides.json');
    const events: OperationUpdatedEvent[] = [];

    const registry = await OperationRegistry.create({
      bundled: SAMPLE_BUNDLE,
      persistOverrideFile,
      onOperationUpdated: (event) => events.push(event),
      now: () => 1_700_000_123_456,
    });

    const updated = await registry.recordDiscovery('posts.list', {
      docId: '9001',
      providedVariables: { __relay_internal__pv__liveFlag: true },
      argumentNames: ['count', 'cursor'],
    });

    expect(updated.source).toBe('runtime');
    expect(updated.docId).toBe('9001');
    expect(updated.flagOverrides).toEqual({ a: 1, b: 2, __relay_internal__pv__liveFlag: true });
    expect(updated.liveProvidedVariables).toEqual({ __relay_internal__pv__liveFlag: true });
    expect(updated.argumentNames).toEqual(['count', 'cursor']);
    expect(events).toEqual([
      {
        operationKey: 'posts.list',
        previousDocId: '100',
        nextDocId: '9001',
        reason: 'discovery',
        timestamp: 1_700_000_123_456,
      },
    ]);

    const files = await readdir(dir);
    expect(files).toEqual(['persisted-overrides.json']);
    const persistedJson = JSON.parse(await readFile(persistOverrideFile, 'utf8')) as unknown;
    const validated = validateOverrideDocument(persistedJson);
    expect(validated.operations['posts.list']?.docId).toBe('9001');
    expect(validated.updatedAt).toBe(new Date(1_700_000_123_456).toISOString());

    const reloaded = await OperationRegistry.create({
      bundled: SAMPLE_BUNDLE,
      overrideFile: persistOverrideFile,
    });
    expect(reloaded.resolve('posts.list').docId).toBe('9001');
    expect(reloaded.resolve('posts.list').argumentNames).toEqual(['count', 'cursor']);
  });

  it('promotes working fallbackDocId while keeping previous docId deduplicated', async () => {
    const events: OperationUpdatedEvent[] = [];
    const registry = await OperationRegistry.create({
      bundled: {
        presets: {},
        operations: {
          'posts.list': {
            friendlyName: 'PostListQuery',
            kind: 'query',
            docId: '100',
            fallbackDocIds: ['200', '100', '300'],
          },
        },
      },
      onOperationUpdated: (event) => events.push(event),
      now: () => 5_000,
    });

    const promoted = registry.promoteFallbackDocId('posts.list', '200');
    expect(promoted.source).toBe('runtime');
    expect(promoted.docId).toBe('200');
    expect(promoted.fallbackDocIds).toEqual(['100', '300']);
    expect(events).toEqual([
      {
        operationKey: 'posts.list',
        previousDocId: '100',
        nextDocId: '200',
        reason: 'fallback_promoted',
        timestamp: 5_000,
      },
    ]);
  });

  it('handles syncRemote TTL, force: true, skipped when unconfigured, and safe corrupt cache startup', async () => {
    const dir = await makeTempDir('metagraph-remote-');
    const cacheFile = join(dir, 'remote-cache.json');
    await writeFile(cacheFile, '{corrupt json', 'utf8');

    const unconfigured = await OperationRegistry.create({ bundled: SAMPLE_BUNDLE });
    expect(await unconfigured.syncRemote()).toBe('skipped');

    let clock = 100_000;
    let callCount = 0;
    const fetcher = vi.fn<RemoteFetchAdapter>(async (_url, headers) => {
      callCount += 1;
      if (callCount === 1) {
        return {
          status: 200,
          etag: '"v1"',
          body: JSON.stringify({
            schemaVersion: 1,
            updatedAt: '2026-12-06T00:00:00.000Z',
            operations: { 'posts.list': { docId: '7777' } },
          }),
        };
      }
      if (callCount === 2) {
        expect(headers['If-None-Match']).toBe('"v1"');
        return { status: 304, etag: '"v1"', body: '' };
      }
      return { status: 500, body: 'Server error' };
    });

    const registry = await OperationRegistry.create({
      bundled: SAMPLE_BUNDLE,
      remote: {
        url: 'https://registry.example.test/overrides.json',
        cacheFile,
        ttlMs: 10_000,
        fetcher,
      },
      now: () => clock,
    });

    expect(registry.resolve('posts.list').docId).toBe('100');

    expect(await registry.syncRemote()).toBe('updated');
    expect(registry.resolve('posts.list').docId).toBe('7777');
    expect(registry.resolve('posts.list').source).toBe('override');
    expect(fetcher).toHaveBeenCalledTimes(1);

    clock += 5_000;
    expect(await registry.syncRemote()).toBe('skipped');
    expect(fetcher).toHaveBeenCalledTimes(1);

    expect(await registry.syncRemote(true)).toBe('not_modified');
    expect(fetcher).toHaveBeenCalledTimes(2);

    clock += 10_001;
    expect(await registry.syncRemote()).toBe('fallback');
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(registry.resolve('posts.list').docId).toBe('7777');
  });

  it('hydrates from bundledDir, guards Object.prototype keys, and rolls back incomplete patches', async () => {
    const dir = await makeTempDir('metagraph-dir-');
    await writeJsonAtomic(join(dir, 'presets', 'relay-flags.json'), {
      schemaVersion: 1,
      presets: { base: { __relay_internal__pv__flag: true } },
    });
    await writeJsonAtomic(join(dir, 'web', 'index.json'), {
      schemaVersion: 1,
      files: ['feed.json'],
    });
    await writeJsonAtomic(join(dir, 'web', 'feed.json'), {
      schemaVersion: 1,
      operations: {
        'feed.read': { friendlyName: 'FeedReadQuery', kind: 'query', docId: '4242', flagPresets: ['base'] },
      },
    });

    const registry = await OperationRegistry.create({ bundledDir: dir });
    expect(registry.resolve('feed.read').docId).toBe('4242');
    expect(registry.has('toString')).toBe(false);
    expect(() => registry.resolve('toString')).toThrow(MetaGraphError);

    expect(() => registry.patch('incomplete.op', { docId: '111' })).toThrow(MetaGraphError);
    expect(registry.has('incomplete.op')).toBe(false);

    const added = registry.patch('custom.op', {
      friendlyName: 'CustomOpQuery',
      kind: 'query',
      clientDocId: 'client-1',
    });
    expect(added.source).toBe('runtime');
    expect(added.clientDocId).toBe('client-1');
  });

  it('clears stale remoteEtag on 200 without ETag, restores fetchedAt TTL on restart, and survives disk-write failures', async () => {
    const dir = await makeTempDir('metagraph-reg-b8-');
    const cacheFile = join(dir, 'cache.json');
    await writeJsonAtomic(cacheFile, {
      etag: '"v1"',
      fetchedAt: 95_000,
      document: {
        schemaVersion: 1,
        updatedAt: '2026-12-06T00:00:00.000Z',
        operations: { 'posts.list': { docId: '7777' } },
      },
    });

    const seenIfNoneMatch: Array<string | undefined> = [];
    let call = 0;
    const fetcher = vi.fn<RemoteFetchAdapter>(async (_url, headers) => {
      call += 1;
      seenIfNoneMatch.push(headers['If-None-Match']);
      if (call === 1) {
        return {
          status: 200,
          body: JSON.stringify({
            schemaVersion: 1,
            updatedAt: '2026-12-06T01:00:00.000Z',
            operations: { 'posts.list': { docId: '8888' } },
          }),
        };
      }
      return { status: 304, body: '' };
    });

    const restarted = await OperationRegistry.create({
      bundled: SAMPLE_BUNDLE,
      remote: { url: 'https://registry.example.test/overrides.json', cacheFile, ttlMs: 10_000, fetcher },
      now: () => 100_000,
    });
    expect(await restarted.syncRemote()).toBe('skipped');
    expect(fetcher).not.toHaveBeenCalled();

    expect(await restarted.syncRemote(true)).toBe('updated');
    expect(restarted.resolve('posts.list').docId).toBe('8888');
    expect(seenIfNoneMatch[0]).toBe('"v1"');

    expect(await restarted.syncRemote(true)).toBe('not_modified');
    expect(seenIfNoneMatch[1]).toBeUndefined();

    const unwritableTarget = join(dir, 'dir-instead-of-file');
    await mkdir(unwritableTarget);
    const warnings: Array<{ msg: string; meta: Readonly<Record<string, unknown>> | undefined }> = [];
    const client = await createMetaGraph({
      drivers: {
        logger: {
          debug: vi.fn(),
          info: vi.fn(),
          error: vi.fn(),
          warn: (msg, meta) => warnings.push({ msg, meta }),
        },
      },
      registry: {
        bundled: SAMPLE_BUNDLE,
        syncOnInit: true,
        persistOverrideFile: unwritableTarget,
        remote: {
          url: 'https://registry.example.test/overrides.json',
          cacheFile: unwritableTarget,
          fetcher: async () => ({
            status: 200,
            body: JSON.stringify({
              schemaVersion: 1,
              updatedAt: '2026-12-06T02:00:00.000Z',
              operations: { 'posts.list': { docId: '9999' } },
            }),
          }),
        },
      },
    });
    expect(client.registry.resolve('posts.list').docId).toBe('9999');
    expect(warnings.length).toBeGreaterThanOrEqual(1);

    await expect(client.registry.recordDiscovery('posts.list', { docId: '9998' })).resolves.toMatchObject({ docId: '9998' });
    expect(warnings.length).toBeGreaterThanOrEqual(2);
  });

  it('serializes concurrent persistOverrideFile writes and sanitizes forbidden keys in defaults/patch', async () => {
    const dir = await makeTempDir('metagraph-reg-c4-');
    const persistOverrideFile = join(dir, 'concurrent.json');
    const registry = await OperationRegistry.create({
      bundled: SAMPLE_BUNDLE,
      persistOverrideFile,
    });

    await Promise.all([
      registry.recordDiscovery('posts.list', { docId: '1001' }),
      registry.recordDiscovery('posts.create', { docId: '1002' }),
    ]);
    const saved = validateOverrideDocument(JSON.parse(await readFile(persistOverrideFile, 'utf8')));
    expect(saved.operations['posts.list']?.docId).toBe('1001');
    expect(saved.operations['posts.create']?.docId).toBe('1002');

    const pollutedDefaults = JSON.parse('{"count":5,"__proto__":{"polluted":true}}') as Record<string, unknown>;
    const patched = registry.patch('brand.new', {
      friendlyName: 'BrandNewQuery',
      kind: 'query',
      docId: '555',
      defaults: pollutedDefaults,
    });
    expect(Object.hasOwn(patched.defaults ?? {}, '__proto__')).toBe(false);
    expect(patched.defaults).toEqual({ count: 5 });
  });
});
