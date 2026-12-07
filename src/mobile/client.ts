import { createHash, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import axios, { AxiosHeaders, type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { isTransientNetworkError, MetaGraphError } from '../core/protocol/errors.js';
import { NOOP_LOGGER, type Logger, type ProxyConfig } from '../core/transport/contracts.js';
import { createProxyAgents } from '../core/transport/proxy-agent.js';
import { isRecord, readNumber, readString } from '../core/utils/guard.js';
import { sleepAbortable } from '../core/utils/retry.js';
import { mergeMobileProfile, type MobileWireProfile } from './profile.js';
import { classifyMobileErrors, parseMobileFrames } from './screen-parser.js';
import type {
  MobileBinaryCallOptions,
  MobileClientOptions,
  MobileGetCallOptions,
  MobileGraphPurpose,
  MobileGraphQLCallOptions,
  MobileRestCallOptions,
  MobileStopReason,
  MobileStopState,
  MobileUploadCallOptions,
} from './types.js';

export { classifyMobileErrors, parseMobileFrames };

const STOP_RANK: Readonly<Record<MobileStopReason, number>> = { auth: 1, http_refusal: 2, rate_limit: 3 };
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([502, 503, 504]);
const VALID_STATUS = (s: number): boolean => (s >= 200 && s < 300) || (s >= 400 && s < 500);
const DEFAULT_TIMEOUT_MS = 120_000;
const UPLOAD_TIMEOUT_MS = 300_000;
const BINARY_TIMEOUT_MS = 600_000;
const MAX_CONTENT_BYTES = 50 * 1024 * 1024;

function digestToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function normalizeOrigin(raw: string): string {
  try { return new URL(raw).origin; } catch (cause: unknown) {
    throw new MetaGraphError({ category: 'validation', message: `Invalid mobile origin '${raw}'`, cause });
  }
}

function isCanonicalAuthError(v: unknown): boolean {
  return isRecord(v) && readNumber(v, 'code') === 190 && readString(v, 'type') === 'OAuthException';
}

function hasCanonicalAuthError(record: Record<string, unknown>): boolean {
  return isCanonicalAuthError(record['error']) || (Array.isArray(record['errors']) && record['errors'].some(isCanonicalAuthError));
}

function isSupportedRestMfa(parsed: URL, altOrigin: string, loginPath: string, record: unknown): boolean {
  if (parsed.origin !== altOrigin || parsed.pathname !== loginPath || !isRecord(record)) return false;
  if (Object.hasOwn(record, 'access_token') || Object.hasOwn(record, 'session_cookies')) return false;
  if (record['errors'] !== undefined && record['errors'] !== null) return false;
  const err = record['error'];
  if (!isRecord(err) || readNumber(err, 'code') !== 406 || !isRecord(err['error_data'])) return false;
  const firstFactor = readString(err['error_data'], 'login_first_factor');
  const uid = readNumber(err['error_data'], 'uid');
  return firstFactor !== undefined && firstFactor.trim().length > 0 && uid !== undefined && Number.isSafeInteger(uid) && uid > 0;
}

function extractErrorResponse(error: unknown): { readonly status?: number; readonly data?: unknown } | undefined {
  if (!isRecord(error) || !isRecord(error['response'])) return undefined;
  const status = readNumber(error['response'], 'status');
  return { ...(status !== undefined ? { status } : {}), data: error['response']['data'] };
}

function makeHttpStatusError(status: number): MetaGraphError {
  const retryable = TRANSIENT_STATUSES.has(status);
  return new MetaGraphError({ category: retryable ? 'network' : 'upstream', message: `Mobile HTTP error (${status})`, httpStatus: status, retryable });
}

function isRetryableGetError(error: unknown): boolean {
  if (error instanceof MetaGraphError && error.httpStatus !== undefined) return TRANSIENT_STATUSES.has(error.httpStatus);
  const status = extractErrorResponse(error)?.status;
  if (status !== undefined) return TRANSIENT_STATUSES.has(status);
  return isTransientNetworkError(error) || (isRecord(error) && readString(error, 'code') === 'ECONNREFUSED');
}

function isCancelError(error: unknown): boolean {
  return axios.isCancel(error) || (isRecord(error) && (readString(error, 'name') === 'CanceledError' || readString(error, 'code') === 'ERR_CANCELED'));
}

function baseHeaders(p: MobileWireProfile, ua: string, engine: string, group: string): Record<string, string> {
  const h = p.headers;
  return { 'User-Agent': ua, [h.connectionType]: 'WIFI', [h.httpEngine]: engine, [h.clientIp]: 'True', [h.serverCluster]: 'True', [h.isRetry]: 'False', [h.deviceGroup]: group };
}

/** HTTPS transport client for `metagraph/mobile` with gzip encoding, strict TLS, transient GET retry, and ranked stop latch. */
export class MobileHttpClient {
  private readonly axiosInstance: AxiosInstance;
  private readonly profile: MobileWireProfile;
  private readonly firstPartyOrigins: ReadonlySet<string>;
  private readonly altGraphOrigin: string;
  private readonly logger: Logger;
  private readonly abortSignal: AbortSignal | undefined;
  private readonly retryDelayMs: number;
  private accessToken: string | null = null;
  private userAgent: string;
  private locale: string;
  private countryCode: string;
  private proxyConfig: ProxyConfig | undefined;
  private epoch = 0;
  private sessionStopped = false;
  private stopDigest: string | null = null;
  private stopReason: MobileStopReason | null = null;

  constructor(options?: MobileClientOptions) {
    this.profile = mergeMobileProfile(options?.profile);
    this.altGraphOrigin = normalizeOrigin(this.profile.origins.altGraph);
    this.firstPartyOrigins = new Set([
      normalizeOrigin(this.profile.origins.graph),
      this.altGraphOrigin,
      normalizeOrigin(this.profile.origins.videoUpload),
      normalizeOrigin(this.profile.origins.resumableUpload),
    ]);
    this.axiosInstance = options?.axiosInstance ?? axios.create({ timeout: DEFAULT_TIMEOUT_MS, maxRedirects: 0, maxContentLength: MAX_CONTENT_BYTES });
    this.userAgent = options?.userAgent?.trim() || this.profile.defaultUserAgent;
    this.locale = options?.locale?.trim() || this.profile.defaultLocale;
    this.countryCode = options?.countryCode?.trim() || this.profile.defaultCountryCode;
    this.proxyConfig = options?.proxy;
    this.abortSignal = options?.signal;
    this.logger = options?.logger ?? NOOP_LOGGER;
    this.retryDelayMs = options?.retryDelayMs ?? 2_000;
  }

  /** Updates the OAuth token, advancing the epoch and clearing an `auth` latch only when the SHA-256 digest changes. */
  setAccessToken(accessToken: string | null): void {
    const next = accessToken !== null && accessToken.length > 0 ? accessToken : null;
    if (next === this.accessToken) return;
    this.accessToken = next;
    this.epoch += 1;
    if (!this.sessionStopped || this.stopReason !== 'auth' || next === null) return;
    if (this.stopDigest === digestToken(next)) return;
    this.sessionStopped = false;
    this.stopDigest = null;
    this.stopReason = null;
  }

  getStopState(): MobileStopState { return { stopped: this.sessionStopped, reason: this.stopReason }; }
  isSignalAborted(): boolean { return this.abortSignal !== undefined && this.abortSignal.aborted; }
  getUserAgent(): string { return this.userAgent; }
  setUserAgent(ua: string): void { this.userAgent = ua.trim() || this.profile.defaultUserAgent; }
  getProfile(): MobileWireProfile { return this.profile; }
  getLocale(): string { return this.locale; }
  getCountryCode(): string { return this.countryCode; }
  setProxyConfig(proxy?: ProxyConfig): void { this.proxyConfig = proxy; }

  /** Captures a guard closure that stays true only while open, un-aborted, and on the same token epoch. */
  captureSessionGuard(): () => boolean {
    const captured = this.epoch;
    return () => !this.sessionStopped && !this.isSignalAborted() && this.epoch === captured;
  }

  private authHeader(parsed: URL): Record<string, string> {
    return this.accessToken !== null && this.firstPartyOrigins.has(parsed.origin) ? { Authorization: `OAuth ${this.accessToken}` } : {};
  }

  private stoppedError(): MetaGraphError {
    const category = this.stopReason === 'rate_limit' ? 'rate_limit' : this.stopReason === 'http_refusal' ? 'permission' : 'auth';
    return new MetaGraphError({ category, message: `Mobile session stopped (${this.stopReason ?? 'auth'})`, details: 'ERR_MOBILE_SESSION_STOPPED' });
  }

  private abortedError(cause?: unknown): MetaGraphError {
    return new MetaGraphError({ category: 'aborted', message: 'Mobile request aborted', ...(cause !== undefined ? { cause } : {}) });
  }

  private assertOpen(expectedEpoch?: number): void {
    if (this.sessionStopped || (expectedEpoch !== undefined && this.epoch !== expectedEpoch)) throw this.stoppedError();
    if (this.isSignalAborted()) throw this.abortedError(this.abortSignal?.reason);
  }

  private validateDestination(rawUrl: string): URL {
    let parsed: URL;
    try { parsed = new URL(rawUrl); } catch (cause: unknown) { throw new MetaGraphError({ category: 'validation', message: 'Mobile request rejected: unsafe URL', details: 'ERR_MOBILE_UNSAFE_URL', cause }); }
    if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '') throw new MetaGraphError({ category: 'validation', message: 'Mobile request rejected: unsafe URL', details: 'ERR_MOBILE_UNSAFE_URL' });
    return parsed;
  }

  private armStop(reason: MobileStopReason): void {
    if (this.sessionStopped && STOP_RANK[reason] <= STOP_RANK[this.stopReason ?? 'auth']) return;
    this.sessionStopped = true;
    this.stopReason = reason;
    this.stopDigest = this.accessToken !== null ? digestToken(this.accessToken) : null;
  }

  private observeResponse(source: { readonly status?: number; readonly data?: unknown } | undefined, epoch: number, parsed: URL): void {
    if (source === undefined || this.epoch !== epoch || !this.firstPartyOrigins.has(parsed.origin)) return;
    const status = source.status;
    if (status === 429) { this.armStop('rate_limit'); return; }
    if (status === 403) { this.armStop('http_refusal'); return; }
    let records: Record<string, unknown>[];
    try { records = parseMobileFrames(source.data); } catch {
      if (status === 401) this.armStop('auth');
      else if (status !== undefined && status >= 400 && status < 500) this.armStop('http_refusal');
      return;
    }
    if (records.some(hasCanonicalAuthError)) { this.armStop('auth'); return; }
    const mfa = records.length === 1 && isSupportedRestMfa(parsed, this.altGraphOrigin, this.profile.paths.restLogin, records[0]);
    if (status === 401 && !mfa) { this.armStop('auth'); return; }
    if (status === 406 && !mfa) { this.armStop('http_refusal'); return; }
    if (status !== undefined && status !== 401 && status !== 406 && status >= 400 && status < 500) this.armStop('http_refusal');
  }

  private buildConfig(rawHeaders: Record<string, string>, host: string, timeout: number, unlimitedBody = false, stripEncoding = false): AxiosRequestConfig {
    const headers = new AxiosHeaders(rawHeaders);
    if (stripEncoding) headers.delete('Content-Encoding');
    headers.set('Host', host, true);
    const agents = createProxyAgents(this.proxyConfig);
    return {
      headers, timeout, maxRedirects: 0, validateStatus: VALID_STATUS, maxContentLength: MAX_CONTENT_BYTES,
      proxy: false, httpAgent: agents.httpAgent, httpsAgent: agents.httpsAgent,
      ...(unlimitedBody ? { maxBodyLength: Infinity } : {}),
      ...(this.abortSignal !== undefined ? { signal: this.abortSignal } : {}),
    };
  }

  private graphHeaders(parsed: URL, traceId: string, purpose: MobileGraphPurpose, friendlyName: string, useGzip: boolean, custom?: Readonly<Record<string, string>>): Record<string, string> {
    const h = this.profile.headers;
    const defaultAuth = this.firstPartyOrigins.has(parsed.origin) ? { Authorization: `OAuth ${this.accessToken ?? 'null'}` } : {};
    return {
      ...baseHeaders(this.profile, this.userAgent, 'Tigon/Liger', '650'),
      'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8', 'Accept-Encoding': 'gzip, deflate, br', Priority: 'u=3,i',
      [h.graphqlClientLibrary]: this.profile.graphCallerClass, [h.graphqlRequestPurpose]: purpose,
      [h.qplActiveFlows]: '{"schema_version":"v2","inprogress_qpls":[],"snapshot_attributes":{}}',
      [h.requestAnalyticsTags]: JSON.stringify({ network_tags: { product: this.profile.appId, purpose, request_category: 'graphql', retry_attempt: '0' }, application_tags: this.profile.graphCallerClass }),
      [h.loggingIds]: `graphql:${traceId}`, [h.friendlyName]: friendlyName,
      ...defaultAuth, ...(useGzip ? { 'Content-Encoding': 'gzip' } : {}), ...custom,
    };
  }

  private buildGraphParams(options: MobileGraphQLCallOptions, traceId: string, purpose: MobileGraphPurpose, includeAlt: boolean): string {
    const fk = this.profile.formKeys;
    return new URLSearchParams({
      method: 'post', pretty: 'false', format: 'json', server_timestamps: 'true', locale: this.locale, purpose,
      ...(includeAlt ? { client_country_code: this.countryCode, [fk.clientContext]: JSON.stringify({ is_background: false }) } : {}),
      [fk.friendlyName]: options.friendlyName ?? '', [fk.callerClass]: options.callerClass ?? this.profile.graphCallerClass,
      ...(options.docId ? { [fk.docId]: options.docId } : { [fk.clientDocId]: options.clientDocId ?? '' }),
      ...(includeAlt ? { [fk.analyticsTags]: JSON.stringify(options.analyticsTags ?? ['GraphServices']) } : options.analyticsTags ? { [fk.analyticsTags]: JSON.stringify(options.analyticsTags) } : {}),
      client_trace_id: options.clientTraceId ?? traceId, variables: JSON.stringify(options.variables ?? {}),
    }).toString();
  }

  private async executePost(url: string, body: unknown, rawHeaders: Record<string, string>, parsed: URL, timeout: number, unlimitedBody = false, stripEncoding = false): Promise<Record<string, unknown>[]> {
    this.assertOpen();
    const epoch = this.epoch;
    try {
      const response = await this.axiosInstance.post(url, body, this.buildConfig(rawHeaders, parsed.host, timeout, unlimitedBody, stripEncoding));
      this.observeResponse(response, epoch, parsed);
      if (!VALID_STATUS(response.status)) throw makeHttpStatusError(response.status);
      return parseMobileFrames(response.data);
    } catch (error: unknown) {
      this.observeResponse(extractErrorResponse(error), epoch, parsed);
      if (isCancelError(error) || this.isSignalAborted()) throw this.abortedError(error);
      this.logger.warn('[MobileHttpClient] POST request failed', { host: parsed.host, path: parsed.pathname });
      throw error;
    }
  }

  /** Sends a mobile GraphQL POST (gzip-compressed by default unless `noGzip` or `rawBody` is set). */
  async graphqlCall(options: MobileGraphQLCallOptions): Promise<Record<string, unknown>[]> {
    const url = options.url ?? `${this.profile.origins.graph}${this.profile.paths.graphql}`;
    const parsed = this.validateDestination(url);
    const traceId = randomUUID();
    const useGzip = options.noGzip !== true && options.rawBody === undefined;
    const encoded = options.rawBody ?? this.buildGraphParams(options, traceId, 'none', false);
    return this.executePost(url, useGzip ? gzipSync(Buffer.from(encoded, 'utf8')) : encoded, this.graphHeaders(parsed, traceId, 'none', options.friendlyName ?? '', useGzip, options.customHeaders), parsed, DEFAULT_TIMEOUT_MS, false, !useGzip);
  }

  /** Sends an uncompressed mobile GraphQL POST against `origins.altGraph` with `purpose=fetch`. */
  async altGraphqlCall(options: MobileGraphQLCallOptions): Promise<Record<string, unknown>[]> {
    const url = options.url ?? `${this.profile.origins.altGraph}${this.profile.paths.graphql}`;
    const parsed = this.validateDestination(url);
    const traceId = randomUUID();
    const body = options.rawBody ?? this.buildGraphParams(options, traceId, 'fetch', true);
    return this.executePost(url, body, this.graphHeaders(parsed, traceId, 'fetch', options.friendlyName ?? '', false, options.customHeaders), parsed, DEFAULT_TIMEOUT_MS, false, true);
  }

  /** Sends an uncompressed form-encoded REST POST request (never retried). */
  async restCall(options: MobileRestCallOptions): Promise<Record<string, unknown>[]> {
    const parsed = this.validateDestination(options.url);
    const h = this.profile.headers;
    return this.executePost(options.url, options.body, {
      ...baseHeaders(this.profile, this.userAgent, 'Liger', '7864'), 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
      [h.simHni]: 'unknown', [h.netHni]: 'unknown', [h.connectionQuality]: 'EXCELLENT', 'Accept-Encoding': 'gzip, deflate', 'Accept-Language': this.locale, ...options.customHeaders,
    }, parsed, DEFAULT_TIMEOUT_MS);
  }

  /** Sends a multipart `form-data` upload POST request (never retried). */
  async uploadCall(options: MobileUploadCallOptions): Promise<Record<string, unknown>[]> {
    const parsed = this.validateDestination(options.url);
    return this.executePost(options.url, options.formData, {
      ...baseHeaders(this.profile, this.userAgent, 'Liger', '7864'), 'Accept-Encoding': 'gzip, deflate', 'Accept-Language': this.locale, Priority: 'u=3, i',
      ...options.formData.getHeaders(), ...this.authHeader(parsed), ...options.customHeaders,
    }, parsed, UPLOAD_TIMEOUT_MS, true);
  }

  /** Sends a raw `application/octet-stream` binary upload POST request (never retried). */
  async postBinaryCall(options: MobileBinaryCallOptions): Promise<Record<string, unknown>[]> {
    const parsed = this.validateDestination(options.url);
    return this.executePost(options.url, options.data, {
      ...baseHeaders(this.profile, this.userAgent, 'Liger', '4990'), 'Content-Type': 'application/octet-stream',
      [this.profile.headers.connectionQuality]: 'EXCELLENT', 'Accept-Encoding': 'gzip, deflate, br', 'Zero-Rated': '0', Priority: 'u=3,i',
      ...this.authHeader(parsed), ...options.customHeaders,
    }, parsed, BINARY_TIMEOUT_MS, true);
  }

  /** Sends an HTTPS GET with bounded transient retry (up to 3 attempts on 502/503/504/socket errors unless `retryPolicy: 'never'`). */
  async getCall(options: MobileGetCallOptions): Promise<unknown> {
    const parsed = this.validateDestination(options.url);
    const config = this.buildConfig({
      ...baseHeaders(this.profile, this.userAgent, 'Liger', '4990'), [this.profile.headers.connectionQuality]: 'EXCELLENT',
      'Accept-Encoding': 'gzip, deflate, br', 'Zero-Rated': '0', ...this.authHeader(parsed), ...options.customHeaders,
    }, parsed.host, DEFAULT_TIMEOUT_MS);
    const maxAttempts = options.retryPolicy === 'never' ? 1 : 3;
    const epoch = this.epoch;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      this.assertOpen(epoch);
      const outcome = await this.attemptGet(options.url, config, epoch, parsed);
      if (outcome.ok) return outcome.data;
      if (isCancelError(outcome.error) || this.isSignalAborted()) throw this.abortedError(outcome.error);
      if (attempt >= maxAttempts || !isRetryableGetError(outcome.error)) throw outcome.error;
      this.assertOpen(epoch);
      await this.waitDelay(attempt * this.retryDelayMs);
    }
    throw new MetaGraphError({ category: 'network', message: 'Mobile GET exhausted retry budget' });
  }

  private async waitDelay(ms: number): Promise<void> {
    try { await sleepAbortable(ms, this.abortSignal); } catch (error: unknown) { throw this.abortedError(error); }
  }

  private async attemptGet(url: string, config: AxiosRequestConfig, epoch: number, parsed: URL): Promise<{ readonly ok: true; readonly data: unknown } | { readonly ok: false; readonly error: unknown }> {
    try {
      const response = await this.axiosInstance.get(url, config);
      this.observeResponse(response, epoch, parsed);
      if (!VALID_STATUS(response.status)) return { ok: false, error: makeHttpStatusError(response.status) };
      return { ok: true, data: response.data };
    } catch (error: unknown) {
      this.observeResponse(extractErrorResponse(error), epoch, parsed);
      return { ok: false, error };
    }
  }
}
