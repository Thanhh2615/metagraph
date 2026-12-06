import { isCheckpointSignal, MetaGraphError, type MetaGraphErrorCategory } from '../protocol/errors.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../protocol/wire-profile.js';
import { raceWithAbort } from '../utils/abort.js';
import { SingleFlight } from '../utils/single-flight.js';
import { CookieJar, type PageCookie } from './cookie-jar.js';
import { buildSyntheticTokens, extractTokensFromHtml, mergeTokenPartials, type TokenBundle } from './token-extractor.js';

const DEFAULT_TOKEN_TTL_MS = 300_000;
const CHECKPOINT_FORM_PATTERN = /<form[^>]{0,200}\baction=["'][^"']{0,256}checkpoint/i;

/** Logical request origin channel tracked by `SessionStore`. */
export type SessionChannel = 'web' | 'business';

/** Resolved authenticated or explicit anonymous session context passed to transports. */
export interface SessionContext {
  readonly channel: SessionChannel;
  readonly userId: string;
  readonly activeActorId: string;
  readonly anonymous: boolean;
  readonly cookieHeader: string;
  readonly tokens: TokenBundle;
}

/** Raw response returned by a `SessionFetcher` during token refresh or browser harvest. */
export interface SessionFetchResult {
  readonly html?: string;
  readonly tokens?: Partial<TokenBundle>;
  readonly cookies?: readonly PageCookie[];
  readonly setCookies?: readonly string[];
  readonly finalUrl?: string;
}

/** Async adapter that fetches bootstrap HTML/tokens/cookies for a given channel. */
export type SessionFetcher = (
  channel: SessionChannel,
  cookieHeader: string,
  signal?: AbortSignal,
  anonymous?: boolean,
) => Promise<SessionFetchResult>;

/** Configuration options for constructing a `SessionStore`. */
export interface SessionStoreOptions {
  readonly cookies?: string | readonly PageCookie[];
  readonly actorId?: string;
  readonly profile?: WireProfile;
  readonly fetcher?: SessionFetcher;
  readonly tokenTtlMs?: number;
  readonly allowCookieBootstrap?: boolean;
  readonly now?: () => number;
}

/** Options controlling actor verification, caching, and abort handling in `ensureContext`. */
export interface EnsureSessionOptions {
  readonly channel: SessionChannel;
  readonly expectedActorId?: string;
  readonly anonymous?: boolean;
  readonly forceRefresh?: boolean;
  readonly signal?: AbortSignal;
}

function sessionError(category: MetaGraphErrorCategory, message: string, cause?: unknown): MetaGraphError {
  return new MetaGraphError({ category, message, ...(cause !== undefined ? { cause } : {}) });
}

function normalizeNonEmpty(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function assertNoImmediateCheckpoint(result: SessionFetchResult): void {
  if (result.finalUrl !== undefined && isCheckpointSignal(result.finalUrl)) {
    throw sessionError('checkpoint', 'Session refresh redirected to a checkpoint gate');
  }
  if (result.html !== undefined && CHECKPOINT_FORM_PATTERN.test(result.html)) {
    throw sessionError('checkpoint', 'Checkpoint challenge form detected in session response');
  }
}

/** Actor-aware cookie and token store with TTL caching and `SingleFlight` refresh deduplication. */
export class SessionStore {
  private readonly profile: WireProfile;
  private readonly jar: CookieJar;
  private readonly fetcher: SessionFetcher | undefined;
  private readonly tokenTtlMs: number;
  private readonly allowCookieBootstrap: boolean;
  private readonly now: () => number;
  private readonly cache = new Map<string, TokenBundle>();
  private readonly refreshFlight = new SingleFlight<TokenBundle>();
  private actorIdOverride: string | undefined;
  private cacheEpoch = 0;

  constructor(options?: SessionStoreOptions) {
    this.profile = options?.profile ?? DEFAULT_WIRE_PROFILE;
    this.now = options?.now ?? (() => Date.now());
    this.jar = CookieJar.fromInput(options?.cookies, this.now());
    this.actorIdOverride = normalizeNonEmpty(options?.actorId);
    this.fetcher = options?.fetcher;
    this.allowCookieBootstrap = options?.allowCookieBootstrap === true;
    const ttl = options?.tokenTtlMs;
    this.tokenTtlMs = ttl !== undefined && Number.isFinite(ttl) && ttl >= 0 ? ttl : DEFAULT_TOKEN_TTL_MS;
  }

  /** Reads the primary user ID from `profile.cookies.userId`. */
  getUserId(): string | undefined {
    return normalizeNonEmpty(this.jar.get(this.profile.cookies.userId));
  }

  /** Resolves the effective actor ID (`actorIdOverride ?? activeActorCookie ?? userCookie`). */
  getActiveActorId(): string | undefined {
    return (
      this.actorIdOverride ??
      normalizeNonEmpty(this.jar.get(this.profile.cookies.activeActorId)) ??
      this.getUserId()
    );
  }

  /** Sets or clears an explicit active actor override and invalidates cached tokens when changed. */
  setActorId(actorId: string | undefined): void {
    const next = normalizeNonEmpty(actorId);
    if (next === this.actorIdOverride) return;
    this.actorIdOverride = next;
    this.invalidate();
  }

  /** Merges updated cookies and invalidates cached token bundles if user or actor identity changed. */
  updateCookies(input: string | readonly PageCookie[]): void {
    this.mutateWithIdentityCheck(() => {
      const incoming = typeof input === 'string' ? CookieJar.fromInput(input).toArray() : input;
      this.jar.mergeCookies(incoming, this.now());
    });
  }

  /** Merges `Set-Cookie` headers and invalidates cached token bundles if identity cookies changed. */
  mergeSetCookieHeaders(headers: readonly string[]): void {
    this.mutateWithIdentityCheck(() => {
      this.jar.mergeSetCookieHeaders(headers);
    });
  }

  /** Serializes current cookies as a deterministic `Cookie` HTTP header value. */
  getCookieHeader(): string {
    return this.jar.toHeaderString();
  }

  /** Increments and returns the cached request sequence counter for `channel` (defaults to `1`). */
  nextRequestSeq(channel: SessionChannel): number {
    const matchedKey = this.resolveCacheKey(channel);
    if (matchedKey === undefined) return 1;
    const existing = this.cache.get(matchedKey);
    if (existing === undefined) return 1;
    const nextSeq = existing.reqSeq + 1;
    this.cache.set(matchedKey, { ...existing, reqSeq: nextSeq });
    return nextSeq;
  }

  /** Clears cached token bundles for `channel`, or across all channels when omitted. */
  invalidate(channel?: SessionChannel): void {
    this.cacheEpoch += 1;
    if (channel === undefined) {
      this.cache.clear();
      return;
    }
    const prefix = `${channel}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  /** Resolves a verified `SessionContext`, refreshing tokens via `SingleFlight` when absent or stale. */
  async ensureContext(options: EnsureSessionOptions): Promise<SessionContext> {
    if (options.signal?.aborted) throw sessionError('aborted', 'Session context request aborted');
    const anonymous = options.anonymous === true;
    if (!this.allowCookieBootstrap || !this.jar.isEmpty()) {
      this.assertActorExpectation(anonymous, options.expectedActorId);
    }
    if (!anonymous && !this.allowCookieBootstrap && this.jar.isEmpty()) {
      throw sessionError('auth', 'Authenticated session requires non-empty cookies');
    }

    const cacheKey = this.buildCacheKey(options.channel, anonymous, this.getActiveActorId());
    const cached = this.cache.get(cacheKey);
    const isFresh =
      cached !== undefined && !options.forceRefresh && this.now() - cached.fetchedAt < this.tokenTtlMs;
    if (isFresh) return this.buildSessionContext(options.channel, anonymous, cached);

    const sharedRefresh = this.refreshFlight.run(cacheKey, () =>
      this.performRefresh(options.channel, anonymous),
    );
    const bundle = await raceWithAbort(sharedRefresh, options.signal, () =>
      sessionError('aborted', 'Session context request aborted'),
    );
    this.assertActorExpectation(anonymous, options.expectedActorId);
    return this.buildSessionContext(options.channel, anonymous, bundle);
  }

  private mutateWithIdentityCheck(mutate: () => void): void {
    const prevUserId = this.getUserId();
    const prevActorId = this.getActiveActorId();
    mutate();
    if (this.getUserId() !== prevUserId || this.getActiveActorId() !== prevActorId) {
      this.invalidate();
    }
  }

  private resolveCacheKey(channel: SessionChannel): string | undefined {
    const actorId = this.getActiveActorId();
    const actorKey = actorId !== undefined ? this.buildCacheKey(channel, false, actorId) : undefined;
    if (actorKey !== undefined && this.cache.has(actorKey)) return actorKey;
    const anonKey = this.buildCacheKey(channel, true);
    return this.cache.has(anonKey) ? anonKey : undefined;
  }

  private buildCacheKey(channel: SessionChannel, anonymous: boolean, actorId?: string): string {
    return `${channel}:${anonymous ? 'anon' : (actorId ?? 'missing')}`;
  }

  private assertActorExpectation(anonymous: boolean, expectedActorId?: string): void {
    if (anonymous || expectedActorId === undefined) return;
    const currentActor = this.getActiveActorId();
    if (currentActor !== expectedActorId) {
      throw sessionError(
        'validation',
        `Expected actor '${expectedActorId}' but current active actor is '${currentActor ?? 'none'}'`,
      );
    }
  }

  private requireIdentity(): { readonly userId: string; readonly activeActorId: string } {
    const userId = this.getUserId();
    const activeActorId = this.getActiveActorId();
    if (userId === undefined || activeActorId === undefined) {
      throw sessionError('auth', 'Authenticated session is missing required user or actor cookies');
    }
    return { userId, activeActorId };
  }

  private applyFetchCookies(result: SessionFetchResult): void {
    if (result.cookies !== undefined && result.cookies.length > 0) {
      this.jar.mergeCookies(result.cookies, this.now());
    }
    if (result.setCookies !== undefined && result.setCookies.length > 0) {
      this.jar.mergeSetCookieHeaders(result.setCookies);
    }
  }

  private async performRefresh(channel: SessionChannel, anonymous: boolean): Promise<TokenBundle> {
    const preFetchEpoch = this.cacheEpoch;
    const preFetchActor = this.getActiveActorId();
    const result = await this.invokeFetcher(channel, anonymous);
    assertNoImmediateCheckpoint(result);
    const staleFlight =
      this.cacheEpoch !== preFetchEpoch || (!anonymous && this.getActiveActorId() !== preFetchActor);
    if (!anonymous && !staleFlight) this.applyFetchCookies(result);
    const htmlTokens = result.html !== undefined ? extractTokensFromHtml(result.html, this.profile) : {};
    const merged = mergeTokenPartials(htmlTokens, result.tokens);
    const hasExpectedToken = anonymous ? Boolean(merged.lsdToken) : Boolean(merged.csrfToken);
    if (!hasExpectedToken && result.html !== undefined && isCheckpointSignal(result.html)) {
      throw sessionError('checkpoint', 'Checkpoint signal detected in session response');
    }
    this.validateFetchedState(anonymous, merged);
    const bundle = buildSyntheticTokens(merged, this.now());
    if (!staleFlight && this.cacheEpoch === preFetchEpoch) {
      this.cache.set(this.buildCacheKey(channel, anonymous, this.getActiveActorId()), bundle);
    }
    return bundle;
  }

  private async invokeFetcher(channel: SessionChannel, anonymous: boolean): Promise<SessionFetchResult> {
    if (this.fetcher === undefined) {
      throw sessionError('auth', 'Session token refresh requires a configured fetcher');
    }
    return this.fetcher(channel, anonymous ? '' : this.getCookieHeader(), undefined, anonymous);
  }

  private validateFetchedState(anonymous: boolean, tokens: Partial<TokenBundle>): void {
    if (anonymous) {
      if (!tokens.lsdToken) throw sessionError('auth', 'Anonymous session refresh did not yield an LSD token');
      return;
    }
    if (!tokens.csrfToken) {
      throw sessionError('auth', 'Authenticated session refresh did not yield a CSRF token');
    }
    this.requireIdentity();
  }

  private buildSessionContext(channel: SessionChannel, anonymous: boolean, tokens: TokenBundle): SessionContext {
    const identity = anonymous ? { userId: '0', activeActorId: '0' } : this.requireIdentity();
    return { channel, ...identity, anonymous, cookieHeader: anonymous ? '' : this.getCookieHeader(), tokens };
  }
}
