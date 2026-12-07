import axios, { type AxiosResponse } from 'axios';
import type { OperationChannel } from '../../registry/types.js';
import { isTransientNetworkError, MetaGraphError } from '../protocol/errors.js';
import type { RawWireResponse } from '../protocol/response-parser.js';
import type { WireProfile } from '../protocol/wire-profile.js';
import type { SessionContext } from '../session/session-store.js';
import { formatRequestCounter } from '../session/token-extractor.js';
import { isForbiddenKey, isRecord, readString } from '../utils/guard.js';
import type { GraphRequest } from './contracts.js';

export const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/** Internal error carrying a retryable upstream HTTP response frame. */
export class RetryableStatusError extends Error {
  constructor(readonly response: RawWireResponse) {
    super(`Transient upstream HTTP status (${response.status})`);
    this.name = 'RetryableStatusError';
  }
}

/** Normalizes a finite numeric option with fallback and minimum floor. */
export function normalizeInt(value: number | undefined, fallback: number, min: number): number {
  return value !== undefined && Number.isFinite(value) && value >= min ? Math.floor(value) : fallback;
}

/** Resolves the base origin URL for a GraphQL operation channel. */
export function resolveChannelOrigin(channel: OperationChannel, profile: WireProfile): string {
  if (channel === 'business') return profile.origins.business;
  if (channel === 'mobile') return profile.origins.mobileGraph;
  return profile.origins.web;
}

function resolveCallerClass(request: GraphRequest, profile: WireProfile): string {
  if (request.callerClass !== undefined && request.callerClass.length > 0) return request.callerClass;
  if (request.channel === 'business') return profile.callerClasses.business;
  return request.channel === 'mobile' ? profile.callerClasses.mobile : profile.callerClasses.web;
}

/** Serializes a `GraphRequest` and `SessionContext` into a `URLSearchParams` form body. */
export function buildGraphFormBody(request: GraphRequest, context: SessionContext, profile: WireProfile): string {
  const { formKeys: fk } = profile;
  const { tokens: tok } = context;
  const params = new URLSearchParams();
  const entries: ReadonlyArray<readonly [string, string | undefined]> = [
    [fk.docId, request.docId], [fk.clientDocId, request.clientDocId], [fk.friendlyName, request.friendlyName],
    [fk.callerClass, resolveCallerClass(request, profile)], [fk.variables, JSON.stringify(request.variables)],
    [fk.csrfToken, tok.csrfToken], [fk.csrfTokenAlt, tok.csrfTokenAlt], [fk.lsdToken, tok.lsdToken],
    [fk.jazoest, tok.jazoest], [fk.actorId, context.activeActorId], [fk.userId, context.userId],
    [fk.asyncFlag, '1'], [fk.reqCounter, formatRequestCounter(tok.reqSeq)],
    [fk.hasteSession, tok.hasteSession], [fk.rev, tok.rev], [fk.spinR, tok.spinR],
    [fk.spinB, tok.spinB], [fk.spinT, tok.spinT], [fk.dyn, tok.dyn], [fk.csr, tok.csr],
    [fk.hsi, tok.hsi], [fk.clientReq, '15'], [fk.serverTimestamps, 'true'], [fk.businessId, request.businessId],
  ];
  const emptyAllowed = new Set<string>([fk.dyn, fk.csr]);
  for (const [key, value] of entries) {
    if (value !== undefined && (value.length > 0 || emptyAllowed.has(key))) params.set(key, value);
  }
  if (request.analyticsTags !== undefined && request.analyticsTags.length > 0) {
    params.set(fk.analyticsTags, JSON.stringify(request.analyticsTags));
  }
  return params.toString();
}

function normalizeHeaderValue(value: unknown): string | readonly string[] | undefined {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (!Array.isArray(value)) return undefined;
  const list = value.filter((item): item is string => typeof item === 'string');
  return list.length > 0 ? list : undefined;
}

/** Normalizes Axios response headers to lowercase while dropping forbidden prototype keys. */
export function normalizeHeaders(raw: unknown): Readonly<Record<string, string | readonly string[] | undefined>> {
  const normalized: Record<string, string | readonly string[] | undefined> = {};
  if (!isRecord(raw)) return normalized;
  for (const [key, value] of Object.entries(raw)) {
    const lower = key.toLowerCase();
    if (isForbiddenKey(lower)) continue;
    const coerced = normalizeHeaderValue(value);
    if (coerced !== undefined) normalized[lower] = coerced;
  }
  return normalized;
}
/** Extracts the final resolved URL after HTTP redirects from an Axios response. */
export function extractFinalUrl(response: AxiosResponse<unknown>, fallbackUrl: string): string {
  if (isRecord(response.request) && isRecord(response.request['res'])) {
    const url = readString(response.request['res'], 'responseUrl');
    if (url !== undefined && url.length > 0) return url;
  }
  if (isRecord(response.request)) {
    const url = readString(response.request, 'responseURL');
    if (url !== undefined && url.length > 0) return url;
  }
  return response.config?.url ?? fallbackUrl;
}
/** Coerces a raw Axios payload into an HTML string. */
export function coerceHtmlBody(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (data === null || data === undefined) return '';
  return typeof data === 'object' ? JSON.stringify(data) : String(data);
}
/** Copies header entries while rejecting forbidden object keys. */
export function mergeSafeHeaders(target: Record<string, string>, extra: Readonly<Record<string, string>>): void {
  for (const [k, v] of Object.entries(extra)) if (!isForbiddenKey(k)) target[k] = v;
}
/** Applies Chromium client-hint headers from `WireProfile`. */
export function applyClientHintHeaders(headers: Record<string, string>, profile: WireProfile): void {
  headers['sec-ch-ua'] = profile.headers.secChUa;
  headers['sec-ch-ua-mobile'] = profile.headers.secChUaMobile;
  headers['sec-ch-ua-platform'] = profile.headers.secChUaPlatform;
}

/** Builds standard GraphQL POST request headers from request, session, origin, and wire profile. */
export function buildGraphHeaders(request: GraphRequest, context: SessionContext, origin: string, profile: WireProfile): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded', Accept: '*/*', Origin: origin, Referer: `${origin}/`,
    [profile.headers.friendlyName]: request.friendlyName, [profile.headers.asbdId]: profile.headers.asbdValue,
    'User-Agent': context.anonymous ? profile.headers.anonymousUserAgent : profile.headers.userAgent,
  };
  if (!context.anonymous) applyClientHintHeaders(headers, profile);
  if (context.tokens.lsdToken.length > 0) headers[profile.headers.lsd] = context.tokens.lsdToken;
  if (context.cookieHeader.length > 0) headers['Cookie'] = context.cookieHeader;
  if (request.compress === true) headers['Content-Encoding'] = 'gzip';
  if (request.extraHeaders !== undefined) mergeSafeHeaders(headers, request.extraHeaders);
  return headers;
}

/** Strips `undefined` values and forbidden prototype keys from raw query parameters. */
export function sanitizeQueryParams(params?: Readonly<Record<string, string | number | boolean | undefined>>): Record<string, string | number | boolean> | undefined {
  if (params === undefined) return undefined;
  const cleaned: Record<string, string | number | boolean> = {};
  let hasEntry = false;
  for (const [key, value] of Object.entries(params)) {
    if (isForbiddenKey(key) || value === undefined) continue;
    cleaned[key] = value;
    hasEntry = true;
  }
  return hasEntry ? cleaned : undefined;
}

function isHeaderCarrier(body: unknown): body is { getHeaders(): unknown } {
  return isRecord(body) && typeof body['getHeaders'] === 'function';
}

function mergeCarrierHeaders(headers: Record<string, string>, body: unknown): void {
  if (!isHeaderCarrier(body)) return;
  const raw = body.getHeaders();
  if (!isRecord(raw)) return;
  for (const [k, v] of Object.entries(raw)) {
    if (!isForbiddenKey(k) && typeof v === 'string') headers[k] = v;
  }
}

/** Builds safe raw request headers, auto-merging multipart `FormData` headers when absent. */
export function buildRawHeaders(explicit?: Readonly<Record<string, string>>, body?: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  mergeCarrierHeaders(headers, body);
  if (explicit !== undefined) mergeSafeHeaders(headers, explicit);
  return headers;
}

/** Maps Axios transport errors and cancellations into `MetaGraphError`. */
export function mapAxiosException(error: unknown, operationKey: string | undefined, allowRetryFlag: boolean, signal?: AbortSignal): MetaGraphError {
  if (error instanceof MetaGraphError) return error;
  const canceled = signal?.aborted || axios.isCancel(error) || (isRecord(error) && readString(error, 'code') === 'ERR_CANCELED');
  const opMeta = operationKey !== undefined ? { operationKey } : {};
  if (canceled) return new MetaGraphError({ category: 'aborted', message: 'HTTP transport request aborted', ...opMeta, cause: error });
  return new MetaGraphError({
    category: 'network',
    message: error instanceof Error ? error.message : 'HTTP transport request failed',
    retryable: allowRetryFlag && isTransientNetworkError(error),
    ...opMeta,
    cause: error,
  });
}
