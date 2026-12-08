import axios from 'axios';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MetaGraphError } from '../../src/core/protocol/errors.js';
import {
  loadOverrideFile,
  loadRegistryDirectory,
  resolveDefaultRegistryDir,
  syncRemoteOverride,
  writeJsonAtomic,
} from '../../src/registry/manifest-loader.js';
import type { RemoteFetchAdapter } from '../../src/registry/types.js';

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

describe('manifest-loader', () => {
  it('resolves default registry dir cleanly without throwing', () => {
    const resolved = resolveDefaultRegistryDir();
    if (resolved !== undefined) {
      expect(existsSync(join(resolved, 'presets', 'relay-flags.json'))).toBe(true);
    } else {
      expect(resolved).toBeUndefined();
    }
  });

  it('loads presets, web index files, and optional mobile operations from directory', async () => {
    const dir = await makeTempDir('metagraph-reg-');
    await writeJsonAtomic(join(dir, 'presets', 'relay-flags.json'), {
      schemaVersion: 1,
      presets: { core: { __relay_internal__pv__fastMode: true } },
    });
    await writeJsonAtomic(join(dir, 'web', 'index.json'), {
      schemaVersion: 1,
      revision: 'rev-2026-12',
      files: ['posts.json', 'auth.json'],
    });
    await writeJsonAtomic(join(dir, 'web', 'posts.json'), {
      schemaVersion: 1,
      domain: 'posts',
      operations: {
        'posts.list': {
          friendlyName: 'PostListQuery',
          kind: 'query',
          docId: '1001',
          flagPresets: ['core'],
        },
      },
    });
    await writeJsonAtomic(join(dir, 'web', 'auth.json'), {
      schemaVersion: 1,
      domain: 'auth',
      operations: {
        'auth.login': {
          friendlyName: 'AuthLoginMutation',
          kind: 'mutation',
          docId: '1002',
        },
      },
    });
    await writeJsonAtomic(join(dir, 'mobile', 'operations.json'), {
      schemaVersion: 1,
      domain: 'mobile',
      operations: {
        'mobile.ping': {
          friendlyName: 'MobilePingQuery',
          kind: 'query',
          docId: '2001',
          channel: 'mobile',
        },
      },
    });

    const loaded = await loadRegistryDirectory(dir);
    expect(loaded.revision).toBe('rev-2026-12');
    expect(loaded.presets['core']?.['__relay_internal__pv__fastMode']).toBe(true);
    expect(Object.keys(loaded.operations).sort()).toEqual(['auth.login', 'mobile.ping', 'posts.list']);

    await rm(join(dir, 'mobile'), { recursive: true, force: true });
    const withoutMobile = await loadRegistryDirectory(dir);
    expect(Object.keys(withoutMobile.operations).sort()).toEqual(['auth.login', 'posts.list']);
  });

  it('rejects duplicate operationKeys across manifest files and unsafe path traversal', async () => {
    const dir = await makeTempDir('metagraph-dup-');
    await writeJsonAtomic(join(dir, 'presets', 'relay-flags.json'), {
      schemaVersion: 1,
      presets: {},
    });
    await writeJsonAtomic(join(dir, 'web', 'index.json'), {
      schemaVersion: 1,
      files: ['a.json', 'b.json'],
    });
    await writeJsonAtomic(join(dir, 'web', 'a.json'), {
      schemaVersion: 1,
      operations: {
        'posts.list': { friendlyName: 'PostListQuery', kind: 'query', docId: '111' },
      },
    });
    await writeJsonAtomic(join(dir, 'web', 'b.json'), {
      schemaVersion: 1,
      operations: {
        'posts.list': { friendlyName: 'PostListQueryV2', kind: 'query', docId: '222' },
      },
    });

    await expect(loadRegistryDirectory(dir)).rejects.toMatchObject({ category: 'validation' });

    await writeJsonAtomic(join(dir, 'web', 'index.json'), {
      schemaVersion: 1,
      files: ['../presets/relay-flags.json'],
    });
    await expect(loadRegistryDirectory(dir)).rejects.toMatchObject({ category: 'validation' });
  });

  it('loads override files (raw or envelope), returns null on ENOENT, and cleans up failed atomic writes', async () => {
    const dir = await makeTempDir('metagraph-ovr-');
    expect(await loadOverrideFile(join(dir, 'missing.json'))).toBeNull();

    const rawFile = join(dir, 'nested', 'override.json');
    await writeJsonAtomic(rawFile, {
      schemaVersion: 1,
      updatedAt: '2026-12-06T00:00:00.000Z',
      operations: { 'posts.list': { docId: '5555' } },
    });
    const parsedRaw = await loadOverrideFile(rawFile);
    expect(parsedRaw?.operations['posts.list']?.docId).toBe('5555');

    const envFile = join(dir, 'envelope.json');
    await writeJsonAtomic(envFile, {
      etag: '"v1"',
      fetchedAt: 1700000000000,
      document: {
        schemaVersion: 1,
        updatedAt: '2026-12-06T00:00:00.000Z',
        operations: { 'posts.list': { docId: '6666' } },
      },
    });
    const parsedEnv = await loadOverrideFile(envFile);
    expect(parsedEnv?.operations['posts.list']?.docId).toBe('6666');

    await writeFile(join(dir, 'corrupt.json'), '{not-valid-json', 'utf8');
    await expect(loadOverrideFile(join(dir, 'corrupt.json'))).rejects.toBeInstanceOf(MetaGraphError);

    await writeFile(join(dir, 'literal-null.json'), 'null', 'utf8');
    await expect(loadOverrideFile(join(dir, 'literal-null.json'))).rejects.toMatchObject({ category: 'validation' });

    const directoryTarget = join(dir, 'existing-dir');
    await mkdir(directoryTarget);
    await expect(writeJsonAtomic(directoryTarget, { ok: true })).rejects.toThrow();
    const entries = await readdir(dir);
    expect(entries.some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('syncs remote overrides with If-None-Match ETag, 304 Not Modified, and 200 atomic cache writes', async () => {
    const dir = await makeTempDir('metagraph-sync-');
    const cacheFile = join(dir, 'remote-cache.json');
    let step = 0;
    const fetcher = vi.fn<RemoteFetchAdapter>(async (_url, headers) => {
      step += 1;
      if (step === 1) {
        expect(headers['If-None-Match']).toBeUndefined();
        return {
          status: 200,
          etag: '"etag-v1"',
          body: JSON.stringify({
            schemaVersion: 1,
            updatedAt: '2026-12-06T01:00:00.000Z',
            operations: { 'posts.list': { docId: '7777' } },
          }),
        };
      }
      expect(headers['If-None-Match']).toBe('"etag-v1"');
      return { status: 304, etag: '"etag-v1"', body: '' };
    });

    const first = await syncRemoteOverride({
      url: 'https://registry.example.test/override.json',
      cacheFile,
      fetcher,
      now: () => 10_000,
    });
    expect(first.status).toBe('updated');
    expect(first.etag).toBe('"etag-v1"');
    expect(first.fetchedAt).toBe(10_000);
    expect(first.override?.operations['posts.list']?.docId).toBe('7777');

    const second = await syncRemoteOverride({
      url: 'https://registry.example.test/override.json',
      cacheFile,
      ...(first.etag !== undefined ? { etag: first.etag } : {}),
      fetcher,
      now: () => 20_000,
    });
    expect(second.status).toBe('not_modified');
    expect(second.etag).toBe('"etag-v1"');
    expect(second.fetchedAt).toBe(20_000);
    expect(second.override?.operations['posts.list']?.docId).toBe('7777');
  });

  it('preserves valid disk cache byte-for-byte with zero stray .tmp files on 500, bad JSON, HTML, invalid schemaVersion, or network error (Review Focus #4)', async () => {
    const dir = await makeTempDir('metagraph-rf4-');
    const cacheFile = join(dir, 'override-cache.json');

    await writeJsonAtomic(cacheFile, {
      etag: '"good-etag"',
      fetchedAt: 1000,
      document: {
        schemaVersion: 1,
        updatedAt: '2026-12-06T00:00:00.000Z',
        operations: {
          'posts.list': { docId: '888888' },
        },
      },
    });
    const originalCacheBytes = await readFile(cacheFile, 'utf8');

    const failureModes: RemoteFetchAdapter[] = [
      async () => ({ status: 500, body: 'Internal Server Error' }),
      async () => ({ status: 200, etag: '"bad-json"', body: '{"schemaVersion":1, broken' }),
      async () => ({ status: 200, etag: '"html"', body: '<!doctype html><html><body>Oops</body></html>' }),
      async () => ({
        status: 200,
        etag: '"bad-ver"',
        body: JSON.stringify({
          schemaVersion: 99,
          updatedAt: '2026-12-06T02:00:00.000Z',
          operations: { 'posts.list': { docId: '999999' } },
        }),
      }),
      async () => {
        throw new Error('ECONNRESET');
      },
    ];

    for (const [index, fetcher] of failureModes.entries()) {
      const result = await syncRemoteOverride({
        url: 'https://registry.example.test/override.json',
        cacheFile,
        fetcher,
        now: () => 50_000 + index,
      });

      expect(result.status).toBe('fallback');
      expect(result.override?.operations['posts.list']?.docId).toBe('888888');
      expect(await readFile(cacheFile, 'utf8')).toBe(originalCacheBytes);
      const files = await readdir(dir);
      expect(files).toEqual(['override-cache.json']);
    }
  });

  it('uses default axios fetcher cleanly and supports memory-only sync without cacheFile', async () => {
    const spy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
      status: 200,
      headers: { etag: '"axios-etag"' },
      data: JSON.stringify({
        schemaVersion: 1,
        updatedAt: '2026-12-06T03:00:00.000Z',
        operations: { 'posts.list': { docId: '31415' } },
      }),
    });

    const result = await syncRemoteOverride({
      url: 'https://registry.example.test/override.json',
      etag: '"prev"',
      headers: { Authorization: 'Bearer tok' },
      timeoutMs: 2500,
      now: () => 99_000,
    });

    expect(result.status).toBe('updated');
    expect(result.etag).toBe('"axios-etag"');
    expect(result.override?.operations['posts.list']?.docId).toBe('31415');
    expect(spy).toHaveBeenCalledWith(
      'https://registry.example.test/override.json',
      expect.objectContaining({
        timeout: 2500,
        responseType: 'text',
        headers: { Authorization: 'Bearer tok', 'If-None-Match': '"prev"' },
      }),
    );
  });
});
