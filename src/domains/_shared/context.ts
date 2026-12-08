import { MetaGraphError } from '../../core/protocol/errors.js';
import { extractByPaths } from '../../core/protocol/response-parser.js';
import type { WireProfile } from '../../core/protocol/wire-profile.js';
import type { SessionStore } from '../../core/session/session-store.js';
import type { CaptchaSolver, Logger, MailInbox, PageDriver, PhoneVerifier } from '../../core/transport/contracts.js';
import type { ExecuteOptions, ExecutionResult } from '../../core/transport/graph-executor.js';
import type { HttpTransport } from '../../core/transport/http-transport.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import { sleepAbortable } from '../../core/utils/retry.js';

export { sleepAbortable };

/** Minimal execution contract required by domain helpers. */
export interface DomainExecutor {
  execute<T = unknown>(
    operationKey: string,
    variables?: Readonly<Record<string, unknown>>,
    options?: ExecuteOptions,
  ): Promise<ExecutionResult<T>>;
}

/** Shared dependency bundle passed to domain operations. */
export interface DomainContext {
  readonly executor: DomainExecutor;
  readonly profile?: WireProfile;
  readonly session?: SessionStore;
  readonly http?: HttpTransport;
  readonly page?: PageDriver;
  readonly logger?: Logger;
  readonly mailInbox?: MailInbox;
  readonly phoneVerifier?: PhoneVerifier;
  readonly captchaSolver?: CaptchaSolver;
}

/** Common per-call execution options accepted across domain functions. */
export interface DomainCallOptions {
  readonly actorId?: string;
  readonly expectedActorId?: string;
  readonly anonymous?: boolean;
  readonly transport?: 'http' | 'browser';
  readonly businessId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

/** Normalized Relay connection slice extracted from upstream responses. */
export interface ConnectionSlice<T = Record<string, unknown>> {
  readonly items: T[];
  readonly hasNextPage: boolean;
  readonly endCursor?: string;
  readonly totalCount?: number;
}

/** Options controlling shared HTTP 3xx redirect resolution (`followHttpRedirects`). */
export interface FollowHttpRedirectsOptions {
  readonly maxHops?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly fallbackToGet?: boolean;
}

const POSITIVE_ID_PATTERN = /^[1-9]\d*$/;
const DEFAULT_MAX_REDIRECT_HOPS = 5;
const COMPACT_COUNT_PATTERN = /([\d.,]+)(?:\s*([KMBT])(?![a-z]))?/i;
const COMMA_THOUSANDS_PATTERN = /^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
const DOT_THOUSANDS_PATTERN = /^\d{1,3}(?:\.\d{3}){2,}$/;
const SUFFIX_MULTIPLIERS: Readonly<Record<string, number>> = { K: 1_000, M: 1_000_000, B: 1_000_000_000, T: 1_000_000_000_000 };

/** Maps domain call options and overrides into `ExecuteOptions`, omitting undefined keys. */
export function toExecuteOptions(options?: DomainCallOptions, overrides?: Partial<ExecuteOptions>): ExecuteOptions | undefined {
  const expectedActorId = overrides?.expectedActorId ?? options?.expectedActorId ?? options?.actorId;
  const anonymous = overrides?.anonymous ?? options?.anonymous;
  const transport = overrides?.transport ?? options?.transport;
  const businessId = overrides?.businessId ?? options?.businessId;
  const timeoutMs = overrides?.timeoutMs ?? options?.timeoutMs;
  const signal = overrides?.signal ?? options?.signal;
  const result: ExecuteOptions = {
    ...(expectedActorId !== undefined ? { expectedActorId } : {}),
    ...(anonymous !== undefined ? { anonymous } : {}),
    ...(transport !== undefined ? { transport } : {}),
    ...(businessId !== undefined ? { businessId } : {}),
    ...(overrides?.compress !== undefined ? { compress: overrides.compress } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    ...(overrides?.allowErrorFrames !== undefined ? { allowErrorFrames: overrides.allowErrorFrames } : {}),
    ...(overrides?.extraHeaders !== undefined ? { extraHeaders: overrides.extraHeaders } : {}),
    ...(signal !== undefined ? { signal } : {}),
  };
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Validates and returns a trimmed non-empty string, throwing `MetaGraphError(validation)` otherwise. */
export function requireNonEmpty(value: string, fieldName: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed.length === 0) throw new MetaGraphError({ category: 'validation', message: `${fieldName} must not be empty` });
  return trimmed;
}

/** Resolves an optional actor ID from an explicit override, `DomainCallOptions`, or active session. */
export function resolveOptionalActorId(
  ctx: DomainContext,
  options?: DomainCallOptions,
  explicitId?: string,
): string | undefined {
  const candidate =
    explicitId ?? options?.actorId ?? options?.expectedActorId ?? ctx.session?.getActiveActorId();
  const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Resolves a required actor ID or throws `MetaGraphError(validation)` when unavailable. */
export function requireActorId(
  ctx: DomainContext,
  options?: DomainCallOptions,
  fallbackId?: string,
  scope = 'domain',
): string {
  const resolved = resolveOptionalActorId(ctx, options, fallbackId);
  if (resolved !== undefined) return resolved;
  throw new MetaGraphError({
    category: 'validation',
    message: `Active actorId is required for ${scope} operations`,
  });
}

/** Validates and parses an `http:` or `https:` URL string (with optional base URL). */
export function parseHttpUrl(rawUrl: string, fieldName = 'url', baseUrl?: string): URL {
  const clean = requireNonEmpty(rawUrl, fieldName);
  let parsed: URL;
  try {
    parsed = baseUrl !== undefined ? new URL(clean, baseUrl) : new URL(clean);
  } catch (cause: unknown) {
    throw new MetaGraphError({ category: 'validation', message: `Invalid URL for ${fieldName}`, cause });
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new MetaGraphError({ category: 'validation', message: `Unsupported URL protocol '${parsed.protocol}'` });
  }
  return parsed;
}

/** Extracts the first HTTP `location` header string from normalized response headers. */
export function readLocationHeader(
  headers: Readonly<Record<string, string | readonly string[] | undefined>> | undefined,
): string | undefined {
  const raw = headers?.['location'];
  if (typeof raw === 'string') return raw.trim().length > 0 ? raw : undefined;
  if (Array.isArray(raw) && typeof raw[0] === 'string' && raw[0].trim().length > 0) return raw[0];
  return undefined;
}

/** Follows HTTP 3xx redirects via `HEAD` with transient retries, optionally falling back once to `GET`. */
export async function followHttpRedirects(
  ctx: DomainContext,
  url: string,
  options?: FollowHttpRedirectsOptions,
): Promise<string> {
  if (ctx.http === undefined) {
    throw new MetaGraphError({ category: 'validation', message: 'HttpTransport is required for resolveRedirectUrl' });
  }
  const startUrl = parseHttpUrl(url, 'url').href;
  const maxHops =
    options?.maxHops !== undefined && Number.isFinite(options.maxHops) && options.maxHops >= 1
      ? Math.floor(options.maxHops)
      : DEFAULT_MAX_REDIRECT_HOPS;
  const reqOpts = {
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.signal !== undefined ? { signal: options.signal } : {}),
  };

  try {
    let current = startUrl;
    for (let hop = 0; hop < maxHops; hop += 1) {
      const res = await ctx.http.requestRaw({
        method: 'HEAD',
        url: current,
        maxRedirects: 0,
        retryTransient: true,
        ...reqOpts,
      });
      const location = res.status >= 300 && res.status < 400 ? readLocationHeader(res.headers) : undefined;
      if (location === undefined) return current;
      const next = parseHttpUrl(location, 'location', current).href;
      if (next === current) return current;
      current = next;
    }
    return current;
  } catch (error: unknown) {
    if (options?.fallbackToGet !== true) throw error;
    const fallback = await ctx.http.requestRaw({
      method: 'GET',
      url: startUrl,
      maxRedirects: maxHops,
      ...reqOpts,
    });
    return fallback.finalUrl ?? startUrl;
  }
}

/** Validates and returns a positive integer string ID, throwing `MetaGraphError(validation)` otherwise. */
export function requirePositiveId(value: string, fieldName: string): string {
  const trimmed = requireNonEmpty(value, fieldName);
  if (!POSITIVE_ID_PATTERN.test(trimmed)) {
    throw new MetaGraphError({ category: 'validation', message: `${fieldName} must be a positive numeric ID` });
  }
  return trimmed;
}

/** Safely reads a dotted path or first matching candidate dotted path from `root`. */
export function readPath(root: unknown, path: string | readonly string[]): unknown {
  return extractByPaths(root, typeof path === 'string' ? [path] : path);
}

function collectRawNodes(conn: Record<string, unknown>): unknown[] {
  if (Array.isArray(conn['edges'])) {
    return conn['edges'].filter((edge): edge is Record<string, unknown> => isRecord(edge))
      .map((edge) => edge['node']).filter((node) => node !== undefined && node !== null);
  }
  if (!Array.isArray(conn['nodes'])) return [];
  return conn['nodes'].filter((node) => node !== undefined && node !== null);
}

/** Extracts items and Relay `page_info` metadata from the first matching candidate path. */
export function extractConnection(root: unknown, candidatePaths: readonly string[]): ConnectionSlice<Record<string, unknown>>;
export function extractConnection<T>(root: unknown, candidatePaths: readonly string[], mapNode: (node: unknown) => T | undefined): ConnectionSlice<T>;
export function extractConnection<T = Record<string, unknown>>(
  root: unknown,
  candidatePaths: readonly string[],
  mapNode?: (node: unknown) => T | undefined,
): ConnectionSlice<T | Record<string, unknown>> {
  const rawConn = readPath(root, candidatePaths);
  if (!isRecord(rawConn)) return { items: [], hasNextPage: false };
  const items: Array<T | Record<string, unknown>> = [];
  for (const rawNode of collectRawNodes(rawConn)) {
    const next = mapNode !== undefined ? mapNode(rawNode) : isRecord(rawNode) ? rawNode : undefined;
    if (next !== undefined) items.push(next);
  }
  const pageInfo = isRecord(rawConn['page_info']) ? rawConn['page_info'] : isRecord(rawConn['pageInfo']) ? rawConn['pageInfo'] : undefined;
  const hasNextPage = pageInfo?.['has_next_page'] === true || pageInfo?.['hasNextPage'] === true;
  const rawCursor = pageInfo !== undefined ? (readString(pageInfo, 'end_cursor') ?? readString(pageInfo, 'endCursor')) : undefined;
  const endCursor = rawCursor !== undefined && rawCursor.trim().length > 0 ? rawCursor.trim() : undefined;
  const totalCount = toFiniteNumber(rawConn['count']) ?? toFiniteNumber(rawConn['total_count']);
  return { items, hasNextPage, ...(endCursor !== undefined ? { endCursor } : {}), ...(totalCount !== undefined ? { totalCount } : {}) };
}

function normalizeCompactDigits(rawNumber: string, multiplier: number): string {
  if (COMMA_THOUSANDS_PATTERN.test(rawNumber)) return rawNumber.replace(/,/g, '');
  if (multiplier === 1 && DOT_THOUSANDS_PATTERN.test(rawNumber)) return rawNumber.replace(/\./g, '');
  return rawNumber.replace(',', '.');
}

/** Parses localized compact social counts (e.g., `"291,5K"`, `"3.2M"`, `"1,234"`) into rounded integers. */
export function parseCompactCount(input: string | number | null | undefined): number {
  if (typeof input === 'number') return Number.isFinite(input) ? Math.round(input) : 0;
  if (typeof input !== 'string') return 0;
  const match = COMPACT_COUNT_PATTERN.exec(input.trim());
  const rawDigits = match?.[1];
  if (rawDigits === undefined) return 0;
  const suffix = match?.[2]?.toUpperCase();
  const multiplier = suffix !== undefined ? (SUFFIX_MULTIPLIERS[suffix] ?? 1) : 1;
  const parsed = Number.parseFloat(normalizeCompactDigits(rawDigits, multiplier));
  return Number.isFinite(parsed) ? Math.round(parsed * multiplier) : 0;
}
