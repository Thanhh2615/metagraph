import { gzipSync } from 'node:zlib';
import axios, { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { MetaGraphError } from '../protocol/errors.js';
import type { RawWireResponse } from '../protocol/response-parser.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../protocol/wire-profile.js';
import type { SessionContext } from '../session/session-store.js';
import { withRetry } from '../utils/retry.js';
import { type GraphRequest, type Logger, NOOP_LOGGER, type ProxyConfig, type TransportAdapter } from './contracts.js';
import {
  applyClientHintHeaders, buildGraphFormBody, buildGraphHeaders, buildRawHeaders,
  coerceHtmlBody, extractFinalUrl, mapAxiosException, normalizeHeaders, normalizeInt,
  resolveChannelOrigin, RetryableStatusError, sanitizeQueryParams, TRANSIENT_HTTP_STATUSES,
} from './http-helpers.js';
import { createProxyAgents } from './proxy-agent.js';

export { buildGraphFormBody };

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_BASE_RETRY_DELAY_MS = 250;

/** Supported HTTP verbs for `HttpTransport.requestRaw`. */
export type RawHttpMethod = 'GET' | 'POST' | 'DELETE' | 'HEAD';

/** Supported response decoding modes for `HttpTransport.requestRaw`. */
export type RawResponseType = 'text' | 'arraybuffer' | 'json';

/** Low-level HTTP request options for REST, upload, and binary transport calls. */
export interface RawHttpRequestOptions {
  readonly method: RawHttpMethod;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly params?: Readonly<Record<string, string | number | boolean | undefined>>;
  readonly body?: unknown;
  readonly responseType?: RawResponseType;
  readonly timeoutMs?: number;
  readonly maxRedirects?: number;
  readonly retryTransient?: boolean;
  readonly signal?: AbortSignal;
}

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

/** Pure Node Axios transport supporting proxies, gzip payloads, raw requests, and query-only transient retries. */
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
    return this.dispatchWithRetry(config, request.operationKey, signal);
  }

  /** Performs a browser-like HTML GET request returning status, HTML body, Set-Cookie headers, and finalUrl. */
  async fetchPage(url: string, cookieHeader: string, signal?: AbortSignal): Promise<FetchedPageResponse> {
    if (signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'HTTP page fetch aborted' });
    const raw = await this.dispatchOnce(this.buildPageConfig(url, cookieHeader, signal), undefined, false, signal);
    const setCookieHeader = raw.headers?.['set-cookie'];
    const setCookies = typeof setCookieHeader === 'string' ? [setCookieHeader] : Array.isArray(setCookieHeader) ? [...setCookieHeader] : [];
    return { status: raw.status, html: coerceHtmlBody(raw.body), setCookies, finalUrl: raw.finalUrl ?? url };
  }

  /** Executes a raw HTTP request with proxy/TLS enforcement and query-only transient retries (`GET`/`HEAD`). */
  async requestRaw(options: RawHttpRequestOptions): Promise<RawWireResponse> {
    if (options.signal?.aborted) throw new MetaGraphError({ category: 'aborted', message: 'HTTP transport request aborted' });
    const config = this.buildRawConfig(options);
    const isReadOnly = options.method === 'GET' || options.method === 'HEAD';
    if (options.retryTransient === true && isReadOnly) return this.dispatchWithRetry(config, undefined, options.signal);
    return this.dispatchOnce(config, undefined, false, options.signal);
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

  private buildRawConfig(options: RawHttpRequestOptions): AxiosRequestConfig {
    const responseType = options.responseType ?? 'text';
    const params = sanitizeQueryParams(options.params);
    return {
      method: options.method, url: options.url, headers: buildRawHeaders(options.headers, options.body),
      timeout: normalizeInt(options.timeoutMs, this.timeoutMs, 1), validateStatus: () => true, responseType,
      ...(responseType === 'text' ? { transformResponse: [(data: unknown) => data] } : {}),
      ...(params !== undefined ? { params } : {}),
      ...(options.body !== undefined ? { data: options.body } : {}),
      ...(options.maxRedirects !== undefined ? { maxRedirects: normalizeInt(options.maxRedirects, 5, 0) } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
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

  private async dispatchWithRetry(config: AxiosRequestConfig, operationKey: string | undefined, signal?: AbortSignal): Promise<RawWireResponse> {
    try {
      return await withRetry(
        async (attempt) => {
          const raw = await this.dispatchOnce(config, operationKey, true, signal);
          if (TRANSIENT_HTTP_STATUSES.has(raw.status) && attempt < this.maxRetries) {
            this.logger.warn('[metagraph:http] Retrying transient HTTP response', {
              ...(operationKey !== undefined ? { operationKey } : {}), status: raw.status, attempt: attempt + 1,
            });
            throw new RetryableStatusError(raw);
          }
          return raw;
        },
        {
          maxRetries: this.maxRetries, baseDelayMs: this.baseRetryDelayMs, maxDelayMs: 5_000, jitterRatio: 0.2,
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
