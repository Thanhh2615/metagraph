import type { DiscoveryPatch, FlagPresetMap, FlagValue, ResolvedOperation } from '../../registry/types.js';
import { MetaGraphError } from '../protocol/errors.js';
import { extractByPaths, type ParsedWireResponse } from '../protocol/response-parser.js';
import { isForbiddenKey } from '../utils/guard.js';
import type { GraphRequest, TransportAdapter } from './contracts.js';

const DEFAULT_MAX_FALLBACK_DOC_IDS = 2;

/** Per-call execution overrides for `GraphExecutor.execute`. */
export interface ExecuteOptions {
  readonly expectedActorId?: string;
  readonly anonymous?: boolean;
  readonly transport?: 'http' | 'browser';
  readonly businessId?: string;
  readonly compress?: boolean;
  readonly timeoutMs?: number;
  readonly allowErrorFrames?: boolean;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignal;
}

/** Unified execution result returned by `GraphExecutor.execute` and `MetaGraphClient.execute`. */
export interface ExecutionResult<T = unknown> {
  readonly operationKey: string;
  readonly docId?: string;
  readonly transport: 'http' | 'browser';
  readonly data: T;
  readonly raw: ParsedWireResponse;
  readonly healed: boolean;
}

/** Mutable per-attempt execution state tracked by `GraphExecutor`. */
export interface ExecutionRun {
  spec: ResolvedOperation;
  readonly adapter: TransportAdapter;
  readonly variables: Readonly<Record<string, unknown>>;
  readonly options: ExecuteOptions | undefined;
  authRetried: boolean;
  fallbackAttempted: boolean;
  discoveryAttempted: boolean;
}

/** Discriminated outcome of a fallback `docId` execution attempt. */
export type FallbackOutcome<T> =
  | { readonly ok: true; readonly result: ExecutionResult<T> }
  | { readonly ok: false; readonly error: MetaGraphError };

/** Normalizes `maxFallbackDocIds` to a non-negative integer bounded by the default. */
export function normalizeMaxFallbacks(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : DEFAULT_MAX_FALLBACK_DOC_IDS;
}

/** Builds a structured abort `MetaGraphError` scoped to `operationKey`. */
export function createExecutorAbortError(operationKey: string): MetaGraphError {
  return new MetaGraphError({ category: 'aborted', message: 'Graph execution aborted', operationKey });
}

/** Selects up to `limit` unique fallback `docId` candidates distinct from the active `docId`. */
export function selectFallbackCandidates(spec: ResolvedOperation, limit: number): string[] {
  if (limit === 0 || !spec.fallbackDocIds || spec.fallbackDocIds.length === 0) return [];
  const seen = new Set<string>(spec.docId !== undefined ? [spec.docId] : []);
  const candidates: string[] = [];
  for (const candidate of spec.fallbackDocIds) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    candidates.push(candidate);
    if (candidates.length >= limit) break;
  }
  return candidates;
}

/** Returns true when two optional string arrays have identical ordered elements. */
export function arraysEqual(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((value, idx) => value === b[idx]);
}

function assignSafeFlagEntries(
  target: Record<string, FlagValue>,
  source: Readonly<Record<string, FlagValue>> | undefined,
): void {
  if (source === undefined) return;
  for (const [key, value] of Object.entries(source)) {
    if (!isForbiddenKey(key)) target[key] = value;
  }
}

/** Merges effective flags (`flagPresets -> flagOverrides -> liveProvidedVariables`) for an operation. */
export function mergeEffectiveFlags(
  spec: ResolvedOperation,
  presets: FlagPresetMap,
): Record<string, FlagValue> {
  const effective: Record<string, FlagValue> = {};
  for (const presetName of spec.flagPresets ?? []) {
    if (isForbiddenKey(presetName) || !Object.hasOwn(presets, presetName)) continue;
    assignSafeFlagEntries(effective, presets[presetName]);
  }
  assignSafeFlagEntries(effective, spec.flagOverrides);
  assignSafeFlagEntries(effective, spec.liveProvidedVariables);
  return effective;
}

/** Checks whether `provided` introduces or changes any flag compared to effective merged operation flags. */
export function hasFlagUpdates(
  spec: ResolvedOperation,
  provided: DiscoveryPatch['providedVariables'],
  presets: FlagPresetMap = {},
): boolean {
  if (provided === undefined) return false;
  const effective = mergeEffectiveFlags(spec, presets);
  for (const [key, value] of Object.entries(provided)) {
    if (isForbiddenKey(key)) continue;
    const current = Object.hasOwn(effective, key) ? effective[key] : undefined;
    if (current !== value) return true;
  }
  return false;
}

/** Returns true when a discovery patch changes `docId`, effective flags, or `argumentNames`. */
export function isMeaningfulDiscoveryPatch(
  spec: ResolvedOperation,
  patch: DiscoveryPatch,
  presets: FlagPresetMap = {},
): boolean {
  if (patch.docId !== undefined && patch.docId !== spec.docId) return true;
  if (hasFlagUpdates(spec, patch.providedVariables, presets)) return true;
  return Boolean(patch.argumentNames?.length && !arraysEqual(spec.argumentNames, patch.argumentNames));
}

function flagRecordsEqual(
  a: Readonly<Record<string, FlagValue>> | undefined,
  b: Readonly<Record<string, FlagValue>> | undefined,
): boolean {
  if (a === undefined || b === undefined) return a === b;
  const aKeys = Object.keys(a).filter((key) => !isForbiddenKey(key));
  const bKeys = Object.keys(b).filter((key) => !isForbiddenKey(key));
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

/** Returns true when a re-resolved operation spec differs in identity, flags, or argument metadata. */
export function hasSpecChanged(prev: ResolvedOperation, next: ResolvedOperation): boolean {
  if (prev.docId !== next.docId) return true;
  if (!arraysEqual(prev.argumentNames, next.argumentNames)) return true;
  if (!flagRecordsEqual(prev.flagOverrides, next.flagOverrides)) return true;
  return !flagRecordsEqual(prev.liveProvidedVariables, next.liveProvidedVariables);
}

/** Builds a transport-ready `GraphRequest` from a resolved operation, variables, and execute options. */
export function buildGraphRequest(
  spec: ResolvedOperation,
  variables: Readonly<Record<string, unknown>>,
  options: ExecuteOptions | undefined,
  docIdOverride?: string,
): GraphRequest {
  const effectiveDocId = docIdOverride ?? spec.docId;
  return {
    operationKey: spec.key,
    friendlyName: spec.friendlyName,
    kind: spec.kind,
    channel: spec.channel,
    variables,
    browserStrategy: spec.browserStrategy,
    ...(effectiveDocId !== undefined ? { docId: effectiveDocId } : {}),
    ...(spec.clientDocId !== undefined ? { clientDocId: spec.clientDocId } : {}),
    ...(spec.callerClass !== undefined ? { callerClass: spec.callerClass } : {}),
    ...(spec.analyticsTags !== undefined ? { analyticsTags: spec.analyticsTags } : {}),
    ...(options?.businessId !== undefined ? { businessId: options.businessId } : {}),
    ...(options?.compress !== undefined ? { compress: options.compress } : {}),
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.extraHeaders !== undefined ? { extraHeaders: options.extraHeaders } : {}),
  };
}

function extractResponseData<T>(parsed: ParsedWireResponse, responsePaths?: readonly string[]): T {
  if (responsePaths !== undefined && responsePaths.length > 0) {
    // Generic caller-specified projection matching extractByPaths<T>; missing paths return undefined.
    return extractByPaths<T>({ data: parsed.mergedData }, responsePaths) as T;
  }
  // Unprojected caller generic; runtime narrowing happens at domain DTO boundary.
  return parsed.mergedData as T;
}

/** Formats a parsed wire envelope into a typed `ExecutionResult<T>`. */
export function toExecutionResult<T>(
  spec: ResolvedOperation,
  docId: string | undefined,
  transport: 'http' | 'browser',
  raw: ParsedWireResponse,
  healed: boolean,
): ExecutionResult<T> {
  return {
    operationKey: spec.key,
    ...(docId !== undefined ? { docId } : {}),
    transport,
    data: extractResponseData<T>(raw, spec.responsePaths),
    raw,
    healed,
  };
}
