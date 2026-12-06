import { gzipSync } from 'node:zlib';
import axios, { type AxiosInstance, type AxiosRequestConfig, type AxiosResponse } from 'axios';
import type { OperationChannel } from '../../registry/types.js';
import { isTransientNetworkError, MetaGraphError } from '../protocol/errors.js';
import type { RawWireResponse } from '../protocol/response-parser.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../protocol/wire-profile.js';
import type { SessionContext } from '../session/session-store.js';
import { formatRequestCounter } from '../session/token-extractor.js';
import { isForbiddenKey, isRecord, readString } from '../utils/guard.js';
import { withRetry } from '../utils/retry.js';
import { type GraphRequest, type Logger, NOOP_LOGGER, type ProxyConfig, type TransportAdapter } from './contracts.js';
import { createProxyAgents } from './proxy-agent.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_RETRY_DELAY_MS = 250;
const TRANSIENT_HTTP_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);

/** Construction options for `HttpTransport`. */
export interface HttpTransportOptions {
  readonly profile?: WireProfile;
  readonly proxy?: ProxyConfig;
  readonly logger?: Logger;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
  readonly baseRetryDelayMs?: number;
  readonly axiosInstance?: AxiosInstance;
}

/** Response returned by `HttpTransport.fetchPage`. */
export interface FetchedPageResponse {
  readonly status: number;
  readonly html: string;
  readonly setCookies: readonly string[];
  readonly finalUrl: string;
}

class RetryableStatusError extends Error {
  constructor(readonly response: RawWireResponse) {
    super(`Transient upstream HTTP status (${response.status})`);
    this.name = 'RetryableStatusError';
  }
}

function normalizeInt(value: number | undefined, fallback: number, min: number): number {
  return value !== undefined && Number.isFinite(value) && value >= min ? Math.floor(value) : fallback;
}

function resolveChannelOrigin(channel: OperationChannel, profile: WireProfile): string {
  if (channel === 'business') return profile.origins.business;
  if (channel === 'mobile') return profile.origins.mobileGraph;
  return profile.origins.web;
}

function resolveCallerClass(request: GraphRequest, profile: WireProfile): string {
  if (request.callerClass !== undefined && request.callerClass.length > 0) return request.callerClass;
  if (request.channel === 'business') return profile.callerClasses.business;
  if (request.channel === 'mobile') return profile.callerClasses.mobile;
  return profile.callerClasses.web;
}

/** Serializes a `GraphRequest` and `SessionContext` into a `URLSearchParams` form body. */
export function buildGraphFormBody(
  request: GraphRequest,
  context: SessionContext,
  profile: WireProfile,
): string {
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

function normalizeHeaders(raw: unknown): Readonly<Record<string, string | readonly string[] | undefined>> {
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

function extractFinalUrl(response: AxiosResponse<unknown>, fallbackUrl: string): string {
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

function coerceHtmlBody(data: unknown): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (data === null || data === undefined) return '';
  return typeof data === 'object' ? JSON.stringify(data) : String(data);
}

function mergeSafeHeaders(target: Record<string, string>, extra: Readonly<Record<string, string>>): void {
  for (const [k, v] of Object.entries(extra)) {
    if (!isForbiddenKey(k)) target[k] = v;
  }
}

function applyClientHintHeaders(headers: Record<string, string>, profile: WireProfile): void {
  headers['sec-ch-ua'] = profile.headers.secChUa;
  headers['sec-ch-ua-mobile'] = profile.headers.secChUaMobile;
  headers['sec-ch-ua-platform'] = profile.headers.secChUaPlatform;
}

function buildGraphHeaders(
  request: GraphRequest,
  context: SessionContext,
  origin: string,
  profile: WireProfile,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded',
    Accept: '*/*',
    Origin: origin,
    Referer: `${origin}/`,
    [profile.headers.friendlyName]: request.friendlyName,
    [profile.headers.asbdId]: profile.headers.asbdValue,
    'User-Agent': context.anonymous ? profile.headers.anonymousUserAgent : profile.headers.userAgent,
  };
  if (!context.anonymous) applyClientHintHeaders(headers, profile);
  if (context.tokens.lsdToken.length > 0) headers[profile.headers.lsd] = context.tokens.lsdToken;
  if (context.cookieHeader.length > 0) headers['Cookie'] = context.cookieHeader;
  if (request.compress === true) headers['Content-Encoding'] = 'gzip';
  if (request.extraHeaders !== undefined) mergeSafeHeaders(headers, request.extraHeaders);
  return headers;
}

function mapAxiosException(
  error: unknown,
  operationKey: string | undefined,
  allowRetryFlag: boolean,
  signal?: AbortSignal,
): MetaGraphError {
  if (error instanceof MetaGraphError) return error;
  const canceled =
    signal?.aborted || axios.isCancel(error) || (isRecord(error) && readString(error, 'code') === 'ERR_CANCELED');
  if (canceled) {
    return new MetaGraphError({
      category: 'aborted',
      message: 'HTTP transport request aborted',
      ...(operationKey !== undefined ? { operationKey } : {}),
      cause: error,
    });
  }
  return new MetaGraphError({
    category: 'network',
    message: error instanceof Error ? error.message : 'HTTP transport request failed',
    retryable: allowRetryFlag && isTransientNetworkError(error),
    ...(operationKey !== undefined ? { operationKey } : {}),
    cause: error,
  });
}

/** Pure Node Axios transport supporting proxies, gzip payloads, and query-only transient retries. */
export class HttpTransport implements TransportAdapter {
  readonly name = 'http' as const;
  private readonly profile: WireProfile;
  private readonly logger: Logger;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly client: AxiosInstance;

  constructor(options?: HttpTransportOptions) {
    this.profile = options?.profile ?? DEFAULT_WIRE_PROFILE;
    this.logger = options?.logger ?? NOOP_LOGGER;
    this.timeoutMs = normalizeInt(options?.timeoutMs, DEFAULT_TIMEOUT_MS, 1);
    this.maxRetries = normalizeInt(options?.maxRetries, DEFAULT_MAX_RETRIES, 0);
    this.baseRetryDelayMs = normalizeInt(options?.baseRetryDelayMs, DEFAULT_BASE_RETRY_DELAY_MS, 0);
    if (options?.axiosInstance !== undefined) {
      this.client = options.axiosInstance;
      return;
    }
    const agents = createProxyAgents(options?.proxy);
    this.client = axios.create({
      httpAgent: agents.httpAgent,
      httpsAgent: agents.httpsAgent,
      timeout: this.timeoutMs,
      maxRedirects: 5,
      decompress: true,
      ...(options?.proxy !== undefined ? { proxy: false } : {}),
    });
  }

  /** Dispatches a GraphQL request, retrying transient failures strictly for `query` operations. */
  async send(request: GraphRequest, context: SessionContext, signal?: AbortSignal): Promise<RawWireResponse> {
    if (signal?.aborted) {
      throw new MetaGraphError({ category: 'aborted', message: 'HTTP transport request aborted', operationKey: request.operationKey });
    }
    const config = this.buildGraphConfig(request, context, signal);
    if (request.kind === 'mutation') return this.dispatchOnce(config, request.operationKey, false, signal);
    return this.dispatchQueryWithRetry(config, request.operationKey, signal);
  }

  /** Performs a browser-like HTML GET request returning status, HTML body, Set-Cookie headers, and finalUrl. */
  async fetchPage(url: string, cookieHeader: string, signal?: AbortSignal): Promise<FetchedPageResponse> {
    if (signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'HTTP page fetch aborted' });
    const raw = await this.dispatchOnce(this.buildPageConfig(url, cookieHeader, signal), undefined, false, signal);
    const setCookieHeader = raw.headers?.['set-cookie'];
    const setCookies = typeof setCookieHeader === 'string' ? [setCookieHeader] : Array.isArray(setCookieHeader) ? [...setCookieHeader] : [];
    return { status: raw.status, html: coerceHtmlBody(raw.body), setCookies, finalUrl: raw.finalUrl ?? url };
  }

  private buildPageConfig(url: string, cookieHeader: string, signal?: AbortSignal): AxiosRequestConfig {
    const headers: Record<string, string> = {
      'User-Agent': this.profile.headers.userAgent,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    };
    applyClientHintHeaders(headers, this.profile);
    if (cookieHeader.length > 0) headers['Cookie'] = cookieHeader;
    return {
      method: 'GET', url, headers, timeout: this.timeoutMs, validateStatus: () => true,
      responseType: 'text', transformResponse: [(data: unknown) => data], ...(signal !== undefined ? { signal } : {}),
    };
  }

  private buildGraphConfig(request: GraphRequest, context: SessionContext, signal?: AbortSignal): AxiosRequestConfig {
    const origin = resolveChannelOrigin(request.channel, this.profile);
    const rawForm = buildGraphFormBody(request, context, this.profile);
    const data: string | Buffer = request.compress === true ? gzipSync(Buffer.from(rawForm, 'utf8')) : rawForm;
    return {
      method: 'POST', url: `${origin}${this.profile.paths.graphql}`, data,
      headers: buildGraphHeaders(request, context, origin, this.profile),
      timeout: normalizeInt(request.timeoutMs, this.timeoutMs, 1), validateStatus: () => true,
      responseType: 'text', transformResponse: [(payload: unknown) => payload], ...(signal !== undefined ? { signal } : {}),
    };
  }

  private async dispatchOnce(
    config: AxiosRequestConfig, operationKey: string | undefined, allowRetryFlag: boolean, signal?: AbortSignal,
  ): Promise<RawWireResponse> {
    try {
      const response = await this.client.request<unknown>(config);
      return { status: response.status, headers: normalizeHeaders(response.headers), body: response.data, finalUrl: extractFinalUrl(response, config.url ?? '') };
    } catch (error: unknown) {
      throw mapAxiosException(error, operationKey, allowRetryFlag, signal);
    }
  }

  private async dispatchQueryWithRetry(config: AxiosRequestConfig, operationKey: string, signal?: AbortSignal): Promise<RawWireResponse> {
    try {
      return await withRetry(
        async (attempt) => {
          const raw = await this.dispatchOnce(config, operationKey, true, signal);
          if (TRANSIENT_HTTP_STATUSES.has(raw.status) && attempt < this.maxRetries) {
            this.logger.warn('[metagraph:http] Retrying transient HTTP response', { operationKey, status: raw.status, attempt: attempt + 1 });
            throw new RetryableStatusError(raw);
          }
          return raw;
        },
        {
          maxRetries: this.maxRetries,
          baseDelayMs: this.baseRetryDelayMs,
          maxDelayMs: 5_000,
          jitterRatio: 0.2,
          ...(signal !== undefined ? { signal } : {}),
          shouldRetry: (err) => err instanceof RetryableStatusError || (err instanceof MetaGraphError && err.category === 'network' && err.retryable),
        },
      );
    } catch (error: unknown) {
      if (error instanceof RetryableStatusError) return error.response;
      if (error instanceof MetaGraphError) throw error;
      throw mapAxiosException(error, operationKey, false, signal);
    }
  }
}
