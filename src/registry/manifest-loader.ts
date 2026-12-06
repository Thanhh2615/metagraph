import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import { MetaGraphError } from '../core/protocol/errors.js';
import { isForbiddenKey, isRecord, readNumber, readString } from '../core/utils/guard.js';
import type { FlagPresetMap, OperationSpec, OverrideDocument, RemoteFetchAdapter } from './types.js';
import { validateManifestDocument, validateOverrideDocument, validatePresetDocument } from './validator.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const MISSING_FILE = Symbol('MISSING_FILE');

/** Disk cache envelope stored for synchronized remote override documents. */
export interface OverrideCacheEnvelope {
  readonly etag?: string;
  readonly fetchedAt?: number;
  readonly document: OverrideDocument;
}

/** Input options for `syncRemoteOverride`. */
export interface SyncRemoteOverrideOptions {
  readonly url: string;
  readonly cacheFile?: string;
  readonly etag?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  readonly fetcher?: RemoteFetchAdapter;
  readonly onWarn?: (message: string, meta?: Record<string, unknown>) => void;
  readonly now?: () => number;
}

/** Outcome returned by `syncRemoteOverride`. */
export interface SyncRemoteOverrideResult {
  readonly status: 'updated' | 'not_modified' | 'fallback';
  readonly override: OverrideDocument | null;
  readonly etag?: string;
  readonly fetchedAt: number;
}

function resolveModuleDir(): string {
  try {
    if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url.length > 0) {
      return dirname(fileURLToPath(import.meta.url));
    }
  } catch {
    // Fallback to CommonJS __dirname or process.cwd() when bundled as CJS.
  }
  if (typeof __dirname === 'string' && __dirname.length > 0) return __dirname;
  return process.cwd();
}

/** Probes default registry candidate paths and returns the first directory containing `presets/relay-flags.json`. */
export function resolveDefaultRegistryDir(): string | undefined {
  const moduleDir = resolveModuleDir();
  const candidates = [
    resolve(moduleDir, '../../registry'),
    resolve(moduleDir, '../registry'),
    resolve(process.cwd(), 'registry'),
  ];
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'presets', 'relay-flags.json'))) {
      return candidate;
    }
  }
  return undefined;
}

function isEnoentError(error: unknown): boolean {
  return isRecord(error) && readString(error, 'code') === 'ENOENT';
}

async function readJsonFile(filePath: string, allowMissing = false): Promise<unknown> {
  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error: unknown) {
    if (allowMissing && isEnoentError(error)) return MISSING_FILE;
    throw new MetaGraphError({
      category: 'validation',
      message: `Failed to read registry file '${filePath}'`,
      cause: error,
    });
  }
  try {
    return JSON.parse(content) as unknown;
  } catch (error: unknown) {
    throw new MetaGraphError({
      category: 'validation',
      message: `Malformed JSON in registry file '${filePath}'`,
      cause: error,
    });
  }
}

function parseWebIndex(raw: unknown): { readonly revision: string; readonly files: readonly string[] } {
  if (!isRecord(raw) || readNumber(raw, 'schemaVersion') !== 1 || !Array.isArray(raw['files'])) {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid web/index.json manifest index' });
  }
  const files: string[] = [];
  for (const entry of raw['files']) {
    if (typeof entry !== 'string' || entry.trim().length === 0) {
      throw new MetaGraphError({ category: 'validation', message: 'Invalid file entry in web/index.json' });
    }
    files.push(entry);
  }
  const revision = readString(raw, 'revision')?.trim();
  return { revision: revision && revision.length > 0 ? revision : '1', files };
}

function resolveInsideDir(baseDir: string, childPath: string): string {
  const resolved = resolve(baseDir, childPath);
  const rel = relative(baseDir, resolved);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new MetaGraphError({ category: 'validation', message: `Unsafe manifest file path '${childPath}'` });
  }
  return resolved;
}

function mergeUniqueOperations(
  target: Record<string, OperationSpec>,
  incoming: Readonly<Record<string, OperationSpec>>,
  sourceLabel: string,
): void {
  for (const [key, spec] of Object.entries(incoming)) {
    if (isForbiddenKey(key)) {
      throw new MetaGraphError({ category: 'validation', message: `Forbidden operation key '${key}' in ${sourceLabel}` });
    }
    if (Object.hasOwn(target, key)) {
      throw new MetaGraphError({
        category: 'validation',
        operationKey: key,
        message: `Duplicate operationKey '${key}' found in ${sourceLabel}`,
      });
    }
    target[key] = spec;
  }
}

/** Loads presets, `web/index.json` manifests, and optional `mobile/operations.json` from a registry directory. */
export async function loadRegistryDirectory(
  dirPath: string,
): Promise<{ readonly presets: FlagPresetMap; readonly operations: Record<string, OperationSpec>; readonly revision: string }> {
  const rawPresets = await readJsonFile(join(dirPath, 'presets', 'relay-flags.json'));
  const presets = validatePresetDocument(rawPresets);
  const knownPresets = new Set(Object.keys(presets));
  const webDir = join(dirPath, 'web');
  const index = parseWebIndex(await readJsonFile(join(webDir, 'index.json')));
  const operations: Record<string, OperationSpec> = {};

  for (const fileName of index.files) {
    const manifestPath = resolveInsideDir(webDir, fileName);
    const manifest = validateManifestDocument(await readJsonFile(manifestPath), knownPresets);
    mergeUniqueOperations(operations, manifest.operations, fileName);
  }

  const rawMobile = await readJsonFile(join(dirPath, 'mobile', 'operations.json'), true);
  if (rawMobile !== MISSING_FILE) {
    const mobileManifest = validateManifestDocument(rawMobile, knownPresets);
    mergeUniqueOperations(operations, mobileManifest.operations, 'mobile/operations.json');
  }
  return { presets, operations, revision: index.revision };
}

/** Loads an override file or cached remote envelope, returning `null` when missing. */
export async function loadOverrideCacheEnvelope(filePath: string): Promise<OverrideCacheEnvelope | null> {
  const parsed = await readJsonFile(filePath, true);
  if (parsed === MISSING_FILE) return null;
  if (isRecord(parsed) && Object.hasOwn(parsed, 'document') && !Object.hasOwn(parsed, 'operations')) {
    const document = validateOverrideDocument(parsed['document']);
    const etag = readString(parsed, 'etag');
    const fetchedAt = readNumber(parsed, 'fetchedAt');
    return {
      document,
      ...(etag !== undefined ? { etag } : {}),
      ...(fetchedAt !== undefined ? { fetchedAt } : {}),
    };
  }
  return { document: validateOverrideDocument(parsed) };
}

/** Loads and validates a local override JSON file (raw `OverrideDocument` or cached envelope). */
export async function loadOverrideFile(filePath: string): Promise<OverrideDocument | null> {
  const envelope = await loadOverrideCacheEnvelope(filePath);
  return envelope?.document ?? null;
}

/** Writes JSON atomically via a process-unique `.tmp` sibling file followed by `rename`. */
export async function writeJsonAtomic(filePath: string, payload: unknown): Promise<void> {
  const serialized = JSON.stringify(payload, null, 2);
  if (serialized === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'Cannot serialize undefined payload' });
  }
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, `${serialized}\n`, 'utf8');
    await rename(tmpPath, filePath);
  } catch (error: unknown) {
    await unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

async function defaultRemoteFetcher(
  url: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs: number,
): Promise<{ readonly status: number; readonly etag?: string; readonly body: string }> {
  const res = await axios.get<unknown>(url, {
    headers: { ...headers },
    timeout: timeoutMs,
    responseType: 'text',
    transformResponse: [(data: unknown) => data],
    validateStatus: () => true,
  });
  const rawEtag = res.headers['etag'];
  const headerEtag = Array.isArray(rawEtag) ? rawEtag[0] : rawEtag;
  const etag = typeof headerEtag === 'string' && headerEtag.trim().length > 0 ? headerEtag : undefined;
  const body = typeof res.data === 'string' ? res.data : String(res.data ?? '');
  return { status: res.status, body, ...(etag !== undefined ? { etag } : {}) };
}

async function readExistingCacheSafe(cacheFile: string | undefined): Promise<OverrideCacheEnvelope | null> {
  if (cacheFile === undefined) return null;
  try {
    return await loadOverrideCacheEnvelope(cacheFile);
  } catch {
    return null;
  }
}

function parseRemoteOverrideBody(body: string): OverrideDocument | null {
  const trimmed = body.trim();
  if (trimmed.length === 0 || trimmed.startsWith('<')) return null;
  try {
    return validateOverrideDocument(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

async function invokeRemoteFetch(
  options: SyncRemoteOverrideOptions,
  requestEtag: string | undefined,
): Promise<{ readonly status: number; readonly etag?: string; readonly body: string } | null> {
  const headers: Record<string, string> = { ...options.headers };
  if (requestEtag !== undefined) headers['If-None-Match'] = requestEtag;
  const fetcher = options.fetcher ?? defaultRemoteFetcher;
  try {
    return await fetcher(options.url, headers, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  } catch (error: unknown) {
    options.onWarn?.('[metagraph:registry] Remote override fetch failed; using fallback', {
      url: options.url,
      reason: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Synchronizes a remote override manifest using `If-None-Match` ETag validation and atomic disk caching. */
export async function syncRemoteOverride(options: SyncRemoteOverrideOptions): Promise<SyncRemoteOverrideResult> {
  const fetchedAt = (options.now ?? Date.now)();
  const existing = await readExistingCacheSafe(options.cacheFile);
  const requestEtag = options.etag ?? existing?.etag;
  const fallbackResult: SyncRemoteOverrideResult = {
    status: 'fallback',
    override: existing?.document ?? null,
    ...(requestEtag !== undefined ? { etag: requestEtag } : {}),
    fetchedAt,
  };

  const response = await invokeRemoteFetch(options, requestEtag);
  if (response === null) return fallbackResult;

  if (response.status === 304) {
    const nextEtag = response.etag ?? requestEtag;
    return { status: 'not_modified', override: existing?.document ?? null, ...(nextEtag !== undefined ? { etag: nextEtag } : {}), fetchedAt };
  }
  if (response.status !== 200) {
    options.onWarn?.('[metagraph:registry] Remote override returned non-200 status; using fallback', {
      url: options.url,
      status: response.status,
    });
    return fallbackResult;
  }

  const document = parseRemoteOverrideBody(response.body);
  if (document === null) {
    options.onWarn?.('[metagraph:registry] Remote override failed JSON/schema validation; using fallback', {
      url: options.url,
    });
    return fallbackResult;
  }

  if (options.cacheFile !== undefined) {
    try {
      await writeJsonAtomic(options.cacheFile, { ...(response.etag !== undefined ? { etag: response.etag } : {}), fetchedAt, document });
    } catch (error: unknown) {
      options.onWarn?.('[metagraph:registry] Failed to write remote override cache file', {
        cacheFile: options.cacheFile,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { status: 'updated', override: document, ...(response.etag !== undefined ? { etag: response.etag } : {}), fetchedAt };
}
