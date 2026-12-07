import { MetaGraphError } from '../../core/protocol/errors.js';
import { DEFAULT_WIRE_PROFILE } from '../../core/protocol/wire-profile.js';
import { isRecord, readString } from '../../core/utils/guard.js';
import { SingleFlight } from '../../core/utils/single-flight.js';
import { requirePositiveId, type DomainContext } from '../_shared/context.js';
import type {
  BusinessTokenEntry,
  BusinessTokenRequest,
  BusinessTokenScope,
  BusinessTokenStoreOptions,
} from './types.js';

const DEFAULT_TOKEN_TTL_MS = 300_000;

function extractTokenByPattern(payloadText: string, pattern: RegExp): string | undefined {
  const flags = pattern.flags.replace('g', '');
  const regex = new RegExp(pattern.source, flags);
  const match = regex.exec(payloadText);
  const candidate = match?.[1] ?? match?.[0];
  return candidate !== undefined && candidate.trim().length > 0 ? candidate.trim() : undefined;
}

function readDirectTokenField(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined;
  return readString(value, 'apiAccessToken') ?? readString(value, 'access_token');
}

/** Deduplicated, TTL-cached token store for Business Manager API and ads tokens. */
export class BusinessTokenStore {
  private readonly ctx: DomainContext;
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, BusinessTokenEntry>();
  private readonly flight = new SingleFlight<BusinessTokenEntry>();

  constructor(ctx: DomainContext, options: BusinessTokenStoreOptions = {}) {
    this.ctx = ctx;
    this.ttlMs =
      options.ttlMs !== undefined && Number.isFinite(options.ttlMs) && options.ttlMs > 0
        ? Math.floor(options.ttlMs)
        : DEFAULT_TOKEN_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** Returns a cached or freshly fetched token for the requested scope and business ID. */
  async getToken(request: BusinessTokenRequest = {}): Promise<BusinessTokenEntry> {
    const scope: BusinessTokenScope = request.scope ?? 'business';
    const businessId =
      scope === 'business'
        ? requirePositiveId(request.businessId ?? '', 'businessId')
        : request.businessId !== undefined
          ? requirePositiveId(request.businessId, 'businessId')
          : undefined;
    const cacheKey = `${scope}:${businessId ?? 'global'}`;

    if (request.forceRefresh !== true) {
      const existing = this.cache.get(cacheKey);
      if (existing !== undefined && this.now() < existing.expiresAt) {
        return existing;
      }
    }

    return this.flight.run(cacheKey, () =>
      this.refreshAndCache(cacheKey, scope, businessId, request.signal),
    );
  }

  /** Evicts cached tokens matching the optional scope and business ID. */
  invalidate(scope?: BusinessTokenScope, businessId?: string): void {
    if (scope === undefined) {
      this.cache.clear();
      return;
    }
    const cleanId = businessId?.trim();
    if (cleanId !== undefined && cleanId.length > 0) {
      this.cache.delete(`${scope}:${cleanId}`);
      return;
    }
    const prefix = `${scope}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  private async refreshAndCache(
    cacheKey: string,
    scope: BusinessTokenScope,
    businessId: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<BusinessTokenEntry> {
    const token =
      scope === 'business'
        ? await this.fetchBusinessAccessToken(requirePositiveId(businessId ?? '', 'businessId'), signal)
        : await this.fetchAdsToken(signal);
    const fetchedAt = this.now();
    const entry: BusinessTokenEntry = {
      token,
      scope,
      ...(businessId !== undefined ? { businessId } : {}),
      fetchedAt,
      expiresAt: fetchedAt + this.ttlMs,
    };
    this.cache.set(cacheKey, entry);
    return entry;
  }

  private async fetchBusinessAccessToken(businessId: string, signal?: AbortSignal): Promise<string> {
    const profile = this.ctx.profile ?? DEFAULT_WIRE_PROFILE;
    const res = await this.ctx.executor.execute(
      'business.getSettingsConfig',
      { businessID: businessId },
      {
        businessId,
        ...(signal !== undefined ? { signal } : {}),
      },
    );
    const direct = readDirectTokenField(res.data);
    if (direct !== undefined) return direct;
    const serialized = JSON.stringify({ data: res.data, merged: res.raw.mergedData, frames: res.raw.frames });
    const matched = extractTokenByPattern(serialized, profile.tokenPatterns.businessAccessToken);
    if (matched === undefined) {
      throw new MetaGraphError({
        category: 'auth',
        message: 'Unable to extract business access token from settings config',
        operationKey: 'business.getSettingsConfig',
      });
    }
    return matched;
  }

  private async fetchAdsToken(signal?: AbortSignal): Promise<string> {
    if (this.ctx.http === undefined) {
      throw new MetaGraphError({
        category: 'validation',
        message: 'HttpTransport is required to fetch ads token',
      });
    }
    const profile = this.ctx.profile ?? DEFAULT_WIRE_PROFILE;
    const cookieHeader = this.ctx.session !== undefined ? await this.ctx.session.getCookieHeader() : '';
    const candidateUrls = [
      `${profile.origins.web}${profile.paths.bootloader}`,
      `${profile.origins.business}/`,
    ];
    for (const url of candidateUrls) {
      const raw = await this.ctx.http.requestRaw({
        method: 'GET',
        url,
        headers: cookieHeader.length > 0 ? { Cookie: cookieHeader } : {},
        ...(signal !== undefined ? { signal } : {}),
      });
      const text = typeof raw.body === 'string' ? raw.body : JSON.stringify(raw.body ?? '');
      const matched = extractTokenByPattern(text, profile.tokenPatterns.adsToken);
      if (matched !== undefined) return matched;
    }
    throw new MetaGraphError({
      category: 'auth',
      message: 'Unable to resolve ads access token',
    });
  }
}
