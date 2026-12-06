import { isForbiddenKey, isRecord, readString } from '../utils/guard.js';
import {
  classifyHttpStatus,
  classifyUpstreamErrors,
  isCheckpointSignal,
  MetaGraphError,
  normalizeRawGraphErrors,
  type RawGraphError,
} from './errors.js';
import { escapeRawJsonStringControls, scanConcatenatedJson } from './json-scanner.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from './wire-profile.js';

const MAX_SPARSE_ARRAY_INDEX = 100_000;

/** Normalized HTTP or browser-level response passed into `parseWireResponse`. */
export interface RawWireResponse {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly body: unknown;
  readonly finalUrl?: string;
}

/** Parsed and merged GraphQL/Relay response envelope across all frames. */
export interface ParsedWireResponse {
  readonly frames: readonly Record<string, unknown>[];
  readonly mergedData: Record<string, unknown>;
  readonly errors: readonly RawGraphError[];
  readonly extensions?: Record<string, unknown>;
}

/** Options controlling wire prefix stripping, error classification, and frame handling. */
export interface ParseWireOptions {
  readonly profile?: WireProfile;
  readonly operationKey?: string;
  readonly allowErrorFrames?: boolean;
}

type PathSegment = string | number;
type MergeContainer = Record<string, unknown> | unknown[];

function parseError(message: string, httpStatus?: number, operationKey?: string): MetaGraphError {
  return new MetaGraphError({
    category: 'parse',
    message,
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    ...(operationKey !== undefined ? { operationKey } : {}),
  });
}

function buildBodySnippet(body: unknown): string {
  if (typeof body === 'string') return body.slice(0, 1024);
  if (!isRecord(body) && !Array.isArray(body)) return '';
  try {
    return JSON.stringify(body).slice(0, 1024);
  } catch {
    return '';
  }
}

function toRecordFrames(items: readonly unknown[], status: number, opKey?: string): Record<string, unknown>[] {
  if (items.length === 0) throw parseError('Empty JSON response frame list', status, opKey);
  const frames: Record<string, unknown>[] = [];
  for (const item of items) {
    if (!isRecord(item)) throw parseError('Expected JSON object frame', status, opKey);
    frames.push(item);
  }
  return frames;
}

function parseBodyText(rawText: string, status: number, profile: WireProfile, opKey?: string): Record<string, unknown>[] {
  const stripped = rawText.trimStart().replace(profile.responsePrefixPattern, '').trim();
  if (stripped.length === 0) throw parseError('Empty response body', status, opKey);
  if (stripped.startsWith('<')) {
    if (isCheckpointSignal(stripped)) {
      throw new MetaGraphError({
        category: 'checkpoint',
        message: 'Checkpoint HTML response detected',
        httpStatus: status,
        ...(opKey !== undefined ? { operationKey: opKey } : {}),
      });
    }
    throw parseError('Unexpected HTML response body', status, opKey);
  }
  try {
    const parsed: unknown = JSON.parse(escapeRawJsonStringControls(stripped));
    return toRecordFrames(Array.isArray(parsed) ? parsed : [parsed], status, opKey);
  } catch {
    return toRecordFrames(scanConcatenatedJson(stripped, opKey), status, opKey);
  }
}

function extractFrames(raw: RawWireResponse, profile: WireProfile, opKey?: string): Record<string, unknown>[] {
  if (typeof raw.body === 'string') return parseBodyText(raw.body, raw.status, profile, opKey);
  if (Array.isArray(raw.body)) return toRecordFrames(raw.body, raw.status, opKey);
  if (isRecord(raw.body)) return [raw.body];
  throw parseError('Unsupported response body type', raw.status, opKey);
}

function isEmptyPayloadEnvelope(frames: readonly Record<string, unknown>[]): boolean {
  if (frames.length !== 1) return false;
  const frame = frames[0];
  if (!frame || frame['data'] !== undefined || frame['errors'] !== undefined || frame['error'] !== undefined) {
    return false;
  }
  return isRecord(frame['payload']) && Object.keys(frame['payload']).length === 0;
}

function cloneSafeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => cloneSafeValue(item));
  if (isRecord(value)) return deepMergeRecord({}, value);
  return value;
}

function deepMergeRecord(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  for (const [key, value] of Object.entries(source)) {
    if (isForbiddenKey(key) || value === undefined) continue;
    const existing = Object.hasOwn(target, key) ? target[key] : undefined;
    target[key] =
      isRecord(value) && isRecord(existing) ? deepMergeRecord(existing, value) : cloneSafeValue(value);
  }
  return target;
}

function validatePathSegment(segment: unknown, status: number, opKey?: string): PathSegment {
  if (typeof segment === 'string') {
    if (isForbiddenKey(segment)) {
      throw parseError(`Forbidden path segment '${segment}' in incremental frame`, status, opKey);
    }
    return segment;
  }
  if (typeof segment === 'number' && Number.isInteger(segment) && segment >= 0 && segment <= MAX_SPARSE_ARRAY_INDEX) {
    return segment;
  }
  throw parseError('Invalid path segment in incremental frame', status, opKey);
}

function updateSlot(
  container: MergeContainer,
  segment: PathSegment,
  computeNext: (existing: unknown) => unknown,
  status: number,
  opKey?: string,
): unknown {
  if (Array.isArray(container)) {
    if (typeof segment !== 'number') throw parseError('Expected integer index in frame path', status, opKey);
    const next = computeNext(container[segment]);
    container[segment] = next;
    return next;
  }
  if (typeof segment !== 'string') throw parseError('Expected string key in frame path', status, opKey);
  const existing = Object.hasOwn(container, segment) ? container[segment] : undefined;
  const next = computeNext(existing);
  container[segment] = next;
  return next;
}

function ensureContainer(existing: unknown, wantsArray: boolean): MergeContainer {
  if (wantsArray) return Array.isArray(existing) ? existing : [];
  return isRecord(existing) ? existing : {};
}

function mergeLeafValue(existing: unknown, frameData: unknown): unknown {
  return isRecord(frameData) && isRecord(existing)
    ? deepMergeRecord(existing, frameData)
    : cloneSafeValue(frameData);
}

function assignAtPath(
  root: Record<string, unknown>,
  segments: readonly PathSegment[],
  frameData: unknown,
  status: number,
  opKey?: string,
): void {
  if (frameData === undefined) return;
  if (segments.length === 0) {
    if (isRecord(frameData)) deepMergeRecord(root, frameData);
    return;
  }
  let cursor: MergeContainer = root;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    const nextSeg = segments[i + 1];
    if (seg === undefined || nextSeg === undefined) continue;
    const wantsArray = typeof nextSeg === 'number';
    const next = updateSlot(cursor, seg, (prev) => ensureContainer(prev, wantsArray), status, opKey);
    cursor = ensureContainer(next, wantsArray);
  }
  const lastSeg = segments[segments.length - 1];
  if (lastSeg !== undefined) {
    updateSlot(cursor, lastSeg, (prev) => mergeLeafValue(prev, frameData), status, opKey);
  }
}

function applyFrameData(
  frame: Record<string, unknown>,
  mergedData: Record<string, unknown>,
  status: number,
  opKey?: string,
): void {
  const rawPath = frame['path'];
  if (Array.isArray(rawPath)) {
    const segments = rawPath.map((seg) => validatePathSegment(seg, status, opKey));
    assignAtPath(mergedData, segments, frame['data'], status, opKey);
    return;
  }
  if (rawPath !== undefined && rawPath !== null) throw parseError('Invalid non-array frame path', status, opKey);
  if (isRecord(frame['data'])) deepMergeRecord(mergedData, frame['data']);
}

function normalizeFrameErrors(frame: Record<string, unknown>, traceIdKey: string): RawGraphError[] {
  const errors: RawGraphError[] = [];
  if (Array.isArray(frame['errors'])) {
    errors.push(...normalizeRawGraphErrors(frame['errors'], traceIdKey));
  }
  const rawError = frame['error'];
  if (typeof rawError === 'number' && Number.isFinite(rawError) && rawError !== 0) {
    const message =
      readString(frame, 'errorSummary') ??
      readString(frame, 'errorDescription') ??
      `Upstream request failed (error ${rawError})`;
    const synthetic: Record<string, unknown> = {
      code: rawError,
      summary: frame['errorSummary'],
      description: frame['errorDescription'],
      message,
      ...(Object.hasOwn(frame, traceIdKey) && !isForbiddenKey(traceIdKey) ? { [traceIdKey]: frame[traceIdKey] } : {}),
    };
    errors.push(...normalizeRawGraphErrors([synthetic], traceIdKey));
    return errors;
  }
  if (rawError !== undefined && typeof rawError !== 'number') {
    errors.push(...normalizeRawGraphErrors([rawError], traceIdKey));
  }
  return errors;
}

function mergeResponseFrames(
  frames: readonly Record<string, unknown>[],
  traceIdKey: string,
  status: number,
  opKey?: string,
): { mergedData: Record<string, unknown>; errors: RawGraphError[]; extensions?: Record<string, unknown> } {
  const mergedData: Record<string, unknown> = {};
  const errors: RawGraphError[] = [];
  let extensions: Record<string, unknown> | undefined;

  for (const frame of frames) {
    applyFrameData(frame, mergedData, status, opKey);
    errors.push(...normalizeFrameErrors(frame, traceIdKey));
    if (isRecord(frame['extensions'])) extensions = deepMergeRecord(extensions ?? {}, frame['extensions']);
  }

  return { mergedData, errors, ...(extensions !== undefined ? { extensions } : {}) };
}

function assertHealthyEnvelope(raw: RawWireResponse, opKey?: string): void {
  if (raw.status >= 400 || !Number.isFinite(raw.status)) {
    throw classifyHttpStatus(raw.status, buildBodySnippet(raw.body), raw.finalUrl, opKey);
  }
  if (raw.finalUrl !== undefined && isCheckpointSignal(raw.finalUrl)) {
    throw new MetaGraphError({
      category: 'checkpoint',
      message: 'Checkpoint redirect detected',
      httpStatus: raw.status,
      ...(opKey !== undefined ? { operationKey: opKey } : {}),
    });
  }
}

/** Parses HTTP/GraphQL/Relay NDJSON & incremental delivery responses into a unified envelope. */
export function parseWireResponse(raw: RawWireResponse, options?: ParseWireOptions): ParsedWireResponse {
  const profile = options?.profile ?? DEFAULT_WIRE_PROFILE;
  const opKey = options?.operationKey;

  assertHealthyEnvelope(raw, opKey);

  const frames = extractFrames(raw, profile, opKey);
  if (isEmptyPayloadEnvelope(frames)) {
    throw new MetaGraphError({
      category: 'stale_operation',
      message: 'Empty payload envelope returned by upstream',
      httpStatus: raw.status,
      preExecution: true,
      retryable: false,
      ...(opKey !== undefined ? { operationKey: opKey } : {}),
    });
  }

  const { mergedData, errors, extensions } = mergeResponseFrames(
    frames,
    profile.errorKeys.traceId,
    raw.status,
    opKey,
  );
  if (errors.length > 0 && !options?.allowErrorFrames) {
    throw classifyUpstreamErrors(frames, errors, opKey);
  }

  return { frames, mergedData, errors, ...(extensions !== undefined ? { extensions } : {}) };
}

function stepDottedSegment(cursor: unknown, segment: string): unknown {
  if (segment.length === 0 || isForbiddenKey(segment)) return undefined;
  if (Array.isArray(cursor)) {
    if (!/^\d+$/.test(segment)) return undefined;
    const index = Number(segment);
    return Number.isInteger(index) && index >= 0 && index < cursor.length ? cursor[index] : undefined;
  }
  if (isRecord(cursor) && Object.hasOwn(cursor, segment)) return cursor[segment];
  return undefined;
}

function resolveDottedPath(root: unknown, path: string): unknown {
  if (path.length === 0) return undefined;
  let cursor: unknown = root;
  for (const segment of path.split('.')) {
    cursor = stepDottedSegment(cursor, segment);
    if (cursor === undefined) return undefined;
  }
  return cursor;
}

/**
 * Walks candidate dotted paths from `root` in order, returning the first value !== undefined.
 * Walks strictly from `root` (pass `{ data: parsed.mergedData }` when paths start with `data.`).
 */
export function extractByPaths<T = unknown>(root: unknown, paths?: readonly string[]): T | undefined {
  if (!paths || paths.length === 0) return undefined;
  for (const candidate of paths) {
    const resolved = resolveDottedPath(root, candidate);
    if (resolved !== undefined) {
      // Generic caller-specified projection; runtime narrowing happens at domain DTO boundary.
      return resolved as T;
    }
  }
  return undefined;
}
