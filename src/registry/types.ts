/** Primitive scalar values supported in Relay/GraphQL flag presets and overrides. */
export type FlagValue = boolean | number | string | null;

/** Named groups of Relay feature flags referenced by operation specifications. */
export type FlagPresetMap = Readonly<Record<string, Readonly<Record<string, FlagValue>>>>;

/** GraphQL operation kind determining retry and discovery eligibility. */
export type OperationKind = 'query' | 'mutation';

/** Target session/endpoint channel for an operation. */
export type OperationChannel = 'web' | 'business' | 'mobile';

/** Preferred transport constraint declared on an operation specification. */
export type OperationTransport = 'any' | 'http' | 'browser';

/** Dispatch mechanism used when executing an operation through `BrowserTransport`. */
export type BrowserDispatchStrategy = 'xhr' | 'relay';

/** Declarative specification describing a persisted GraphQL/Relay operation. */
export interface OperationSpec {
  readonly friendlyName: string;
  readonly kind: OperationKind;
  readonly docId?: string;
  readonly fallbackDocIds?: readonly string[];
  readonly clientDocId?: string;
  readonly moduleHint?: string;
  readonly entrypointHints?: readonly string[];
  readonly channel?: OperationChannel;
  readonly transport?: OperationTransport;
  readonly browserStrategy?: BrowserDispatchStrategy;
  readonly flagPresets?: readonly string[];
  readonly flagOverrides?: Readonly<Record<string, FlagValue>>;
  readonly defaults?: Readonly<Record<string, unknown>>;
  readonly responsePaths?: readonly string[];
  readonly argumentNames?: readonly string[];
  readonly callerClass?: string;
  readonly analyticsTags?: readonly string[];
  readonly notes?: string;
}

/** Fully resolved operation specification produced by `OperationRegistry.resolve`. */
export interface ResolvedOperation extends OperationSpec {
  readonly key: string;
  readonly source: 'bundled' | 'override' | 'runtime';
  readonly channel: OperationChannel;
  readonly transport: OperationTransport;
  readonly browserStrategy: BrowserDispatchStrategy;
  readonly liveProvidedVariables?: Readonly<Record<string, FlagValue>>;
}

/** Validated bundled or domain manifest document (`schemaVersion: 1`). */
export interface ManifestDocument {
  readonly schemaVersion: 1;
  readonly revision?: string;
  readonly domain?: string;
  readonly operations: Readonly<Record<string, OperationSpec>>;
}

/** Partial operation and preset override patch document (`schemaVersion: 1`). */
export interface OverrideDocument {
  readonly schemaVersion: 1;
  readonly updatedAt: string;
  readonly revision?: string;
  readonly presets?: FlagPresetMap;
  readonly operations: Readonly<Record<string, Partial<OperationSpec>>>;
}

/** Runtime discovery patch applied after probing live client module descriptors. */
export interface DiscoveryPatch {
  readonly docId?: string;
  readonly providedVariables?: Readonly<Record<string, FlagValue>>;
  readonly argumentNames?: readonly string[];
}

/** Event emitted when an operation changes in the registry runtime layer. */
export interface OperationUpdatedEvent {
  readonly operationKey: string;
  readonly previousDocId?: string;
  readonly nextDocId?: string;
  readonly reason: 'patch' | 'discovery' | 'fallback_promoted';
  readonly timestamp: number;
}

/** In-memory bundled preset and operation collection passed to `OperationRegistry`. */
export interface RegistryBundle {
  readonly presets: FlagPresetMap;
  readonly operations: Readonly<Record<string, OperationSpec>>;
  readonly revision?: string;
}

/** Minimal injectable HTTP GET adapter used for remote override manifest synchronization. */
export type RemoteFetchAdapter = (
  url: string,
  headers: Readonly<Record<string, string>>,
  timeoutMs: number,
) => Promise<{ readonly status: number; readonly etag?: string; readonly body: string }>;

/** Configuration for remote ETag/TTL override synchronization and atomic disk caching. */
export interface RemoteSyncConfig {
  readonly url: string;
  readonly cacheFile?: string;
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetcher?: RemoteFetchAdapter;
}

/** Initialization options for `OperationRegistry.create`. */
export interface RegistryOptions {
  readonly bundled?: RegistryBundle;
  readonly bundledDir?: string;
  readonly overrideFile?: string;
  readonly persistOverrideFile?: string;
  readonly remote?: RemoteSyncConfig;
  readonly onOperationUpdated?: (event: OperationUpdatedEvent) => void;
  readonly logger?: {
    warn(message: string, meta?: Readonly<Record<string, unknown>>): void;
  };
  readonly now?: () => number;
}
