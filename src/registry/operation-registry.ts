import { MetaGraphError } from '../core/protocol/errors.js';
import { isForbiddenKey } from '../core/utils/guard.js';
import {
  loadOverrideCacheEnvelope,
  loadOverrideFile,
  loadRegistryDirectory,
  resolveDefaultRegistryDir,
  syncRemoteOverride,
  writeJsonAtomic,
} from './manifest-loader.js';
import {
  buildDeduplicatedFallbacks,
  mergeOperationPatch,
  mergePresetLayers,
  mergeSafeRecord,
  ownValue,
} from './registry-helpers.js';
import type {
  DiscoveryPatch,
  FlagPresetMap,
  FlagValue,
  OperationSpec,
  OperationUpdatedEvent,
  OverrideDocument,
  RegistryBundle,
  RegistryOptions,
  RemoteSyncConfig,
  ResolvedOperation,
} from './types.js';

const DEFAULT_REMOTE_TTL_MS = 3_600_000;
const DOC_ID_PATTERN = /^\d+$/;

async function resolveBundledLayer(options?: RegistryOptions): Promise<RegistryBundle> {
  if (options?.bundled !== undefined) return options.bundled;
  const dir = options?.bundledDir ?? resolveDefaultRegistryDir();
  return dir !== undefined ? loadRegistryDirectory(dir) : { presets: {}, operations: {} };
}

async function loadRemoteCacheSafe(
  remote?: RemoteSyncConfig,
): Promise<{ override: OverrideDocument | null; etag?: string; fetchedAt?: number }> {
  if (remote?.cacheFile === undefined) return { override: null };
  try {
    const envelope = await loadOverrideCacheEnvelope(remote.cacheFile);
    if (envelope === null) return { override: null };
    return {
      override: envelope.document,
      ...(envelope.etag !== undefined ? { etag: envelope.etag } : {}),
      ...(envelope.fetchedAt !== undefined && Number.isFinite(envelope.fetchedAt)
        ? { fetchedAt: envelope.fetchedAt }
        : {}),
    };
  } catch {
    return { override: null };
  }
}

/** Three-layer operation registry (`runtime > override > bundled`) with serialized discovery persistence and ETag sync. */
export class OperationRegistry {
  private readonly bundled: RegistryBundle;
  private readonly localOverride: OverrideDocument | null;
  private readonly persistOverrideFile: string | undefined;
  private readonly remote: RemoteSyncConfig | undefined;
  private readonly onOperationUpdated: ((event: OperationUpdatedEvent) => void) | undefined;
  private readonly logger: RegistryOptions['logger'];
  private readonly now: () => number;
  private readonly runtimeOps = new Map<string, Partial<OperationSpec>>();
  private readonly runtimeLiveFlags = new Map<string, Record<string, FlagValue>>();
  private remoteOverride: OverrideDocument | null;
  private remoteEtag: string | undefined;
  private lastRemoteSyncAt: number | undefined;
  private persistChain: Promise<void> = Promise.resolve();

  private constructor(
    bundled: RegistryBundle,
    localOverride: OverrideDocument | null,
    remoteOverride: OverrideDocument | null,
    remoteEtag: string | undefined,
    remoteFetchedAt: number | undefined,
    options?: RegistryOptions,
  ) {
    this.bundled = bundled;
    this.localOverride = localOverride;
    this.remoteOverride = remoteOverride;
    this.remoteEtag = remoteEtag;
    this.lastRemoteSyncAt = remoteFetchedAt;
    this.persistOverrideFile = options?.persistOverrideFile;
    this.remote = options?.remote;
    this.onOperationUpdated = options?.onOperationUpdated;
    this.logger = options?.logger;
    this.now = options?.now ?? Date.now;
  }

  /** Asynchronously constructs an `OperationRegistry` from bundled, local override, and cached remote layers. */
  static async create(options?: RegistryOptions): Promise<OperationRegistry> {
    const bundled = await resolveBundledLayer(options);
    const localOverride = options?.overrideFile !== undefined ? await loadOverrideFile(options.overrideFile) : null;
    const remoteCache = await loadRemoteCacheSafe(options?.remote);
    return new OperationRegistry(
      bundled,
      localOverride,
      remoteCache.override,
      remoteCache.etag,
      remoteCache.fetchedAt,
      options,
    );
  }

  /** Resolves an operation by merging `bundled -> override -> runtime` layers; throws `MetaGraphError('validation')` when absent. */
  resolve(operationKey: string): ResolvedOperation {
    const resolved = this.resolveInternal(operationKey);
    if (resolved !== undefined) return resolved;
    throw new MetaGraphError({
      category: 'validation',
      operationKey,
      message: `Operation '${operationKey}' is not registered or missing required identity fields`,
    });
  }

  /** Returns true when `operationKey` can be resolved to a valid operation specification. */
  has(operationKey: string): boolean {
    return this.resolveInternal(operationKey) !== undefined;
  }

  /** Returns a sorted list of all resolvable operation keys across all layers. */
  listKeys(): string[] {
    const keys = new Set<string>([
      ...Object.keys(this.bundled.operations),
      ...Object.keys(this.localOverride?.operations ?? {}),
      ...Object.keys(this.remoteOverride?.operations ?? {}),
      ...this.runtimeOps.keys(),
    ]);
    return [...keys].filter((key) => this.has(key)).sort();
  }

  /** Returns merged relay flag presets (`bundled -> localOverride -> remoteOverride`). */
  getPresets(): FlagPresetMap {
    return mergePresetLayers(this.bundled.presets, this.localOverride?.presets, this.remoteOverride?.presets);
  }

  /** Applies an in-memory runtime patch and emits an `onOperationUpdated` event with `reason: 'patch'`. */
  patch(operationKey: string, patchSpec: Partial<OperationSpec>): ResolvedOperation {
    this.assertValidDocId(operationKey, patchSpec.docId, 'Patch docId must be numeric');
    const previousDocId = this.resolveInternal(operationKey)?.docId;
    const prevRuntime = this.runtimeOps.get(operationKey);
    this.runtimeOps.set(operationKey, mergeOperationPatch(prevRuntime, patchSpec));
    const next = this.resolveInternal(operationKey);
    if (next === undefined) {
      if (prevRuntime === undefined) this.runtimeOps.delete(operationKey);
      else this.runtimeOps.set(operationKey, prevRuntime);
      throw new MetaGraphError({ category: 'validation', operationKey, message: `Patched operation '${operationKey}' is incomplete` });
    }
    this.emitUpdate(operationKey, previousDocId, next.docId, 'patch');
    return next;
  }

  /** Applies live-discovered metadata to the runtime layer, serializing atomic override disk writes safely. */
  async recordDiscovery(operationKey: string, discovery: DiscoveryPatch): Promise<ResolvedOperation> {
    const current = this.resolve(operationKey);
    this.assertValidDocId(operationKey, discovery.docId, 'Discovered docId must be numeric');
    const safeLiveFlags = mergeSafeRecord(undefined, discovery.providedVariables);
    const runtimePatch: Partial<OperationSpec> = {
      ...(discovery.docId !== undefined ? { docId: discovery.docId } : {}),
      ...(safeLiveFlags !== undefined ? { flagOverrides: safeLiveFlags } : {}),
      ...(discovery.argumentNames !== undefined ? { argumentNames: [...discovery.argumentNames] } : {}),
    };
    this.runtimeOps.set(operationKey, mergeOperationPatch(this.runtimeOps.get(operationKey), runtimePatch));
    const mergedLive = mergeSafeRecord(this.runtimeLiveFlags.get(operationKey), safeLiveFlags);
    if (mergedLive !== undefined) this.runtimeLiveFlags.set(operationKey, mergedLive);
    const next = this.resolve(operationKey);
    if (this.persistOverrideFile !== undefined) await this.enqueuePersist(operationKey);
    this.emitUpdate(operationKey, current.docId, next.docId, 'discovery');
    return next;
  }

  /** Promotes a working fallback `docId` to primary while preserving the previous ID deduplicated in `fallbackDocIds`. */
  promoteFallbackDocId(operationKey: string, docId: string): ResolvedOperation {
    this.assertValidDocId(operationKey, docId, 'Fallback docId must be numeric');
    const current = this.resolve(operationKey);
    const fallbackDocIds = buildDeduplicatedFallbacks(current.fallbackDocIds, docId, current.docId);
    this.runtimeOps.set(operationKey, mergeOperationPatch(this.runtimeOps.get(operationKey), { docId, fallbackDocIds }));
    const next = this.resolve(operationKey);
    this.emitUpdate(operationKey, current.docId, next.docId, 'fallback_promoted');
    return next;
  }

  /** Exports combined override and runtime deltas as a schema-valid `OverrideDocument`. */
  exportOverrides(): OverrideDocument {
    const keys = new Set<string>([
      ...Object.keys(this.localOverride?.operations ?? {}),
      ...Object.keys(this.remoteOverride?.operations ?? {}),
      ...this.runtimeOps.keys(),
    ]);
    const operations: Record<string, Partial<OperationSpec>> = {};
    for (const key of [...keys].sort()) {
      if (isForbiddenKey(key)) continue;
      const layerMerged = mergeOperationPatch(ownValue(this.localOverride?.operations, key), ownValue(this.remoteOverride?.operations, key));
      operations[key] = mergeOperationPatch(layerMerged, this.runtimeOps.get(key));
    }
    const presets = mergePresetLayers(this.localOverride?.presets, this.remoteOverride?.presets);
    const revision = this.remoteOverride?.revision ?? this.localOverride?.revision;
    return {
      schemaVersion: 1,
      updatedAt: new Date(this.now()).toISOString(),
      ...(revision !== undefined ? { revision } : {}),
      ...(Object.keys(presets).length > 0 ? { presets } : {}),
      operations,
    };
  }

  /** Synchronizes remote overrides respecting configured `ttlMs` unless `force` is true. */
  async syncRemote(force = false): Promise<'updated' | 'not_modified' | 'skipped' | 'fallback'> {
    if (this.remote === undefined) return 'skipped';
    const ttlMs = this.remote.ttlMs ?? DEFAULT_REMOTE_TTL_MS;
    if (!force && this.lastRemoteSyncAt !== undefined && this.now() - this.lastRemoteSyncAt < ttlMs) return 'skipped';
    const result = await syncRemoteOverride({
      url: this.remote.url,
      ...(this.remote.cacheFile !== undefined ? { cacheFile: this.remote.cacheFile } : {}),
      ...(this.remoteEtag !== undefined ? { etag: this.remoteEtag } : {}),
      ...(this.remote.headers !== undefined ? { headers: this.remote.headers } : {}),
      ...(this.remote.timeoutMs !== undefined ? { timeoutMs: this.remote.timeoutMs } : {}),
      ...(this.remote.fetcher !== undefined ? { fetcher: this.remote.fetcher } : {}),
      ...(this.logger !== undefined ? { onWarn: (msg: string, meta?: Record<string, unknown>) => this.logger?.warn(msg, meta) } : {}),
      now: this.now,
    });
    if (result.status === 'fallback') return 'fallback';
    this.remoteEtag = result.status === 'updated' ? result.etag : (result.etag ?? this.remoteEtag);
    this.lastRemoteSyncAt = result.fetchedAt;
    if (result.status === 'updated' || (this.remoteOverride === null && result.override !== null)) {
      this.remoteOverride = result.override;
    }
    return result.status;
  }

  private enqueuePersist(operationKey: string): Promise<void> {
    const targetFile = this.persistOverrideFile;
    if (targetFile === undefined) return Promise.resolve();
    const writeTask = async (): Promise<void> => {
      try {
        await writeJsonAtomic(targetFile, this.exportOverrides());
      } catch (error: unknown) {
        this.logger?.warn('[metagraph:registry] Failed to persist override file', {
          operationKey,
          file: targetFile,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    };
    this.persistChain = this.persistChain.then(writeTask, writeTask);
    return this.persistChain;
  }

  private assertValidDocId(operationKey: string, docId: string | undefined, message: string): void {
    if (isForbiddenKey(operationKey) || operationKey.trim().length === 0) {
      throw new MetaGraphError({ category: 'validation', operationKey, message: 'Invalid operation key' });
    }
    if (docId !== undefined && !DOC_ID_PATTERN.test(docId)) {
      throw new MetaGraphError({ category: 'validation', operationKey, message });
    }
  }

  private resolveInternal(operationKey: string): ResolvedOperation | undefined {
    if (isForbiddenKey(operationKey) || operationKey.trim().length === 0) return undefined;
    const bundled = ownValue(this.bundled.operations, operationKey);
    const local = ownValue(this.localOverride?.operations, operationKey);
    const remote = ownValue(this.remoteOverride?.operations, operationKey);
    const runtime = this.runtimeOps.get(operationKey);
    if (bundled === undefined && local === undefined && remote === undefined && runtime === undefined) return undefined;

    const merged = mergeOperationPatch(mergeOperationPatch(mergeOperationPatch(bundled, local), remote), runtime);
    if (merged.friendlyName === undefined || merged.kind === undefined) return undefined;
    if (merged.docId === undefined && merged.clientDocId === undefined) return undefined;

    const source = runtime !== undefined ? 'runtime' : local !== undefined || remote !== undefined ? 'override' : 'bundled';
    const liveProvidedVariables = this.runtimeLiveFlags.get(operationKey);
    return {
      ...merged,
      friendlyName: merged.friendlyName,
      kind: merged.kind,
      key: operationKey,
      source,
      channel: merged.channel ?? 'web',
      transport: merged.transport ?? 'any',
      browserStrategy: merged.browserStrategy ?? 'xhr',
      ...(liveProvidedVariables !== undefined ? { liveProvidedVariables } : {}),
    };
  }

  private emitUpdate(
    operationKey: string,
    previousDocId: string | undefined,
    nextDocId: string | undefined,
    reason: OperationUpdatedEvent['reason'],
  ): void {
    this.onOperationUpdated?.({
      operationKey,
      ...(previousDocId !== undefined ? { previousDocId } : {}),
      ...(nextDocId !== undefined ? { nextDocId } : {}),
      reason,
      timestamp: this.now(),
    });
  }
}
