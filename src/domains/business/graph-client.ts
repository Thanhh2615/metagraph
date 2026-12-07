import { MetaGraphError, type MetaGraphErrorCategory } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../../core/protocol/wire-profile.js';
import type { RawHttpMethod } from '../../core/transport/http-transport.js';
import { isRecord, readString, toFiniteNumber } from '../../core/utils/guard.js';
import { requireNonEmpty, type DomainContext } from '../_shared/context.js';
import type { BusinessTokenStore } from './token-store.js';
import type { GraphAuthMode, GraphClientCallOptions, GraphOriginKind } from './types.js';

const AUTH_RETRY_CODES = new Set<number>([102, 190, 463, 467]);
const DEFAULT_MAX_PAGES = 50;

function resolveOrigin(profile: WireProfile, kind: GraphOriginKind | undefined): string {
  if (kind === 'altGraph') return profile.origins.altGraph;
  if (kind === 'adsGraph') return profile.origins.adsGraph;
  return profile.origins.graph;
}

function buildTrustedOrigins(profile: WireProfile): ReadonlySet<string> {
  return new Set(
    [profile.origins.graph, profile.origins.altGraph, profile.origins.adsGraph].map(
      (origin) => new URL(origin).origin,
    ),
  );
}

function validatePagingNextUrl(nextUrl: string, trustedOrigins: ReadonlySet<string>): string {
  let parsed: URL;
  try {
    parsed = new URL(nextUrl);
  } catch {
    throw new MetaGraphError({ category: 'validation', message: 'Invalid paging.next URL' });
  }
  if (parsed.protocol !== 'https:' || !trustedOrigins.has(parsed.origin)) {
    throw new MetaGraphError({ category: 'validation', message: `Untrusted paging.next origin: ${parsed.origin}` });
  }
  return parsed.toString();
}

function buildTargetUrl(profile: WireProfile, path: string, options: GraphClientCallOptions): string {
  const cleanPath = requireNonEmpty(path, 'path').replace(/^\/+/, '');
  const rawVersion = options.version ?? profile.graphApiVersion;
  const cleanVersion = rawVersion.replace(/^\/+|\/+$/g, '');
  const baseOrigin = resolveOrigin(profile, options.origin).replace(/\/+$/, '');
  return cleanVersion.length > 0 ? `${baseOrigin}/${cleanVersion}/${cleanPath}` : `${baseOrigin}/${cleanPath}`;
}

function sanitizeScalarParams(
  raw: Readonly<Record<string, unknown>> | undefined,
): Record<string, string | number | boolean | undefined> {
  const out: Record<string, string | number | boolean | undefined> = {};
  if (raw === undefined) return out;
  for (const [key, val] of Object.entries(raw)) {
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      out[key] = val;
    } else if (val !== undefined && val !== null) {
      out[key] = JSON.stringify(val);
    }
  }
  return out;
}

function encodeRequestBody(
  body: Readonly<Record<string, unknown>> | string | undefined,
  headers: Record<string, string>,
): string | undefined {
  if (body === undefined) return undefined;
  if (typeof body === 'string') return body;
  const contentTypeKey = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
  const contentType = contentTypeKey !== undefined ? headers[contentTypeKey] : undefined;
  if (contentType !== undefined && contentType.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams();
    const entries = Object.entries(sanitizeScalarParams(body)).filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined);
    for (const [key, val] of entries) form.set(key, String(val));
    return form.toString();
  }
  if (contentTypeKey === undefined) headers['Content-Type'] = 'application/json';
  return JSON.stringify(body);
}

function parseJsonBody(rawBody: unknown): unknown {
  if (typeof rawBody !== 'string') return rawBody;
  const trimmed = rawBody.trim();
  if (trimmed.length === 0) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    return rawBody;
  }
}

function extractPageItems(payload: unknown): unknown[] {
  if (!isRecord(payload) || !Array.isArray(payload['data'])) return [];
  return payload['data'];
}

function extractGraphError(parsed: unknown): { readonly code?: number; readonly message?: string } | undefined {
  if (!isRecord(parsed) || !isRecord(parsed['error'])) return undefined;
  const errObj = parsed['error'];
  const code = toFiniteNumber(errObj['code']);
  const message = readString(errObj, 'message');
  return {
    ...(code !== undefined ? { code: Math.round(code) } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

/** HTTP Graph API client wired with BusinessTokenStore auto-refresh and strict pagination validation. */
export class BusinessGraphClient {
  private readonly ctx: DomainContext;
  private readonly tokenStore: BusinessTokenStore;

  constructor(ctx: DomainContext, tokenStore: BusinessTokenStore) {
    this.ctx = ctx;
    this.tokenStore = tokenStore;
  }

  /** Performs a Graph API GET request. */
  async get(path: string, options: GraphClientCallOptions = {}): Promise<unknown> {
    const profile = this.ctx.profile ?? DEFAULT_WIRE_PROFILE;
    return this.requestUrl('GET', buildTargetUrl(profile, path, options), options, 1);
  }

  /** Performs a Graph API POST request. */
  async post(path: string, options: GraphClientCallOptions = {}): Promise<unknown> {
    const profile = this.ctx.profile ?? DEFAULT_WIRE_PROFILE;
    return this.requestUrl('POST', buildTargetUrl(profile, path, options), options, 1);
  }

  /** Performs a Graph API DELETE request. */
  async delete(path: string, options: GraphClientCallOptions = {}): Promise<unknown> {
    const profile = this.ctx.profile ?? DEFAULT_WIRE_PROFILE;
    return this.requestUrl('DELETE', buildTargetUrl(profile, path, options), options, 1);
  }

  /** Follows `paging.next` across trusted origins and collects all page items. */
  async getAll(path: string, options: GraphClientCallOptions = {}): Promise<unknown[]> {
    const profile = this.ctx.profile ?? DEFAULT_WIRE_PROFILE;
    const trustedOrigins = buildTrustedOrigins(profile);
    const maxPages =
      options.maxPages !== undefined && Number.isFinite(options.maxPages) && options.maxPages > 0
        ? Math.floor(options.maxPages)
        : DEFAULT_MAX_PAGES;

    const collected: unknown[] = [];
    let nextUrl: string | undefined = buildTargetUrl(profile, path, options);

    for (let pageIndex = 0; pageIndex < maxPages && nextUrl !== undefined; pageIndex += 1) {
      const pageOpts = pageIndex === 0 ? options : { ...options, params: {} };
      const payload = await this.requestUrl('GET', nextUrl, pageOpts, 1);
      collected.push(...extractPageItems(payload));
      const rawNext = isRecord(payload) && isRecord(payload['paging']) ? readString(payload['paging'], 'next') : undefined;
      nextUrl = rawNext !== undefined ? validatePagingNextUrl(rawNext, trustedOrigins) : undefined;
    }
    return collected;
  }

  private async requestUrl(
    method: RawHttpMethod,
    url: string,
    options: GraphClientCallOptions,
    retryRemaining: number,
    forceRefresh = false,
  ): Promise<unknown> {
    if (this.ctx.http === undefined) {
      throw new MetaGraphError({ category: 'validation', message: 'HttpTransport is required for BusinessGraphClient' });
    }
    const scope = options.scope ?? 'business';
    const authMode: GraphAuthMode = options.authMode ?? 'bearer';
    const token = options.accessToken ?? (await this.tokenStore.getToken({
      scope,
      ...(forceRefresh ? { forceRefresh: true } : {}),
      ...(options.businessId !== undefined ? { businessId: options.businessId } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    })).token;

    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (authMode === 'bearer') headers['Authorization'] = `Bearer ${token}`;

    const params = sanitizeScalarParams(options.params);
    const parsedUrl = new URL(url);
    if (authMode === 'query') {
      if (options.accessToken === undefined) parsedUrl.searchParams.delete('access_token');
      if (!parsedUrl.searchParams.has('access_token')) params['access_token'] = token;
    }
    const finalUrl = parsedUrl.toString();

    const encodedBody = encodeRequestBody(options.body, headers);
    const raw = await this.ctx.http.requestRaw({
      method,
      url: finalUrl,
      headers,
      params,
      ...(encodedBody !== undefined ? { body: encodedBody } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });

    const parsed = parseJsonBody(raw.body);
    const graphErr = extractGraphError(parsed);
    const isAuthFailure = (graphErr?.code !== undefined && AUTH_RETRY_CODES.has(graphErr.code)) || raw.status === 401;

    if (isAuthFailure && retryRemaining > 0 && options.accessToken === undefined) {
      this.tokenStore.invalidate(scope, options.businessId);
      return this.requestUrl(method, url, options, retryRemaining - 1, true);
    }
    if (graphErr !== undefined || raw.status >= 400) {
      const category: MetaGraphErrorCategory =
        (graphErr?.code !== undefined && AUTH_RETRY_CODES.has(graphErr.code)) || raw.status === 401 || raw.status === 403
          ? 'auth'
          : raw.status === 429
            ? 'rate_limit'
            : raw.status >= 500
              ? 'network'
              : 'upstream';
      throw new MetaGraphError({
        category,
        httpStatus: raw.status,
        ...(graphErr?.code !== undefined ? { upstreamCode: graphErr.code } : {}),
        message: graphErr?.message ?? `Graph API request failed with status ${raw.status}`,
      });
    }
    return parsed;
  }
}
