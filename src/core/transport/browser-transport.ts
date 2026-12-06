import { MetaGraphError } from '../protocol/errors.js';
import type { RawWireResponse } from '../protocol/response-parser.js';
import { DEFAULT_WIRE_PROFILE, type WireProfile } from '../protocol/wire-profile.js';
import type { SessionChannel, SessionContext } from '../session/session-store.js';
import { formatRequestCounter, type TokenBundle } from '../session/token-extractor.js';
import { raceWithAbort } from '../utils/abort.js';
import { isForbiddenKey, isRecord, readNumber, readString } from '../utils/guard.js';
import { buildRelayDispatchScript, buildTokenHarvestScript, buildXhrDispatchScript } from './browser-scripts.js';
import { type GraphRequest, type Logger, NOOP_LOGGER, type PageCookie, type PageDriver, type TransportAdapter } from './contracts.js';

const DEFAULT_TIMEOUT_MS = 30_000;
const STRING_TOKEN_KEYS = [
  'csrfToken', 'csrfTokenAlt', 'lsdToken', 'jazoest', 'rev', 'spinR', 'spinB', 'spinT', 'hasteSession', 'hsi', 'dyn', 'csr',
] as const;

/** Construction options for `BrowserTransport`. */
export interface BrowserTransportOptions {
  readonly page: PageDriver;
  readonly profile?: WireProfile;
  readonly logger?: Logger;
  readonly timeoutMs?: number;
}

/** Optional parameters accepted by `BrowserTransport.harvestSession`. */
export interface HarvestSessionOptions {
  readonly channel?: SessionChannel;
  readonly signal?: AbortSignal;
}

/** Result returned by `BrowserTransport.harvestSession`. */
export interface HarvestedBrowserSession {
  readonly cookies: readonly PageCookie[];
  readonly tokens: Partial<TokenBundle>;
}

function normalizeTimeoutMs(value: number | undefined, fallback: number = DEFAULT_TIMEOUT_MS): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

function resolveCallerClass(request: GraphRequest, profile: WireProfile): string {
  if (request.callerClass !== undefined && request.callerClass.length > 0) return request.callerClass;
  if (request.channel === 'business') return profile.callerClasses.business;
  if (request.channel === 'mobile') return profile.callerClasses.mobile;
  return profile.callerClasses.web;
}

function createAbortError(message: string, operationKey?: string): MetaGraphError {
  return new MetaGraphError({ category: 'aborted', message, ...(operationKey !== undefined ? { operationKey } : {}) });
}

function isAbortSignal(value: AbortSignal | HarvestSessionOptions): value is AbortSignal {
  return value instanceof AbortSignal || ('aborted' in value && typeof value.aborted === 'boolean');
}

function resolveHarvestArgs(
  signalOrOptions?: AbortSignal | HarvestSessionOptions,
  channelArg?: SessionChannel,
): { readonly signal: AbortSignal | undefined; readonly channel: SessionChannel } {
  if (signalOrOptions === undefined) {
    return { signal: undefined, channel: channelArg ?? 'web' };
  }
  if (isAbortSignal(signalOrOptions)) {
    return { signal: signalOrOptions, channel: channelArg ?? 'web' };
  }
  return { signal: signalOrOptions.signal, channel: signalOrOptions.channel ?? channelArg ?? 'web' };
}

function buildDispatchPayload(
  request: GraphRequest,
  context: SessionContext,
  profile: WireProfile,
  defaultTimeoutMs: number,
): Readonly<Record<string, unknown>> {
  const { tokens } = context;
  const anon = context.anonymous;
  return {
    url: profile.paths.graphql,
    friendlyName: request.friendlyName,
    kind: request.kind,
    anonymous: anon,
    ...(request.docId !== undefined ? { docId: request.docId } : {}),
    ...(request.clientDocId !== undefined ? { clientDocId: request.clientDocId } : {}),
    callerClass: resolveCallerClass(request, profile),
    variables: request.variables,
    fallbackTokens: {
      csrfToken: anon ? '' : tokens.csrfToken,
      ...(!anon && tokens.csrfTokenAlt !== undefined ? { csrfTokenAlt: tokens.csrfTokenAlt } : {}),
      lsdToken: tokens.lsdToken,
      jazoest: tokens.jazoest,
      actorId: anon ? '0' : context.activeActorId,
      userId: anon ? '0' : context.userId,
      reqCounter: formatRequestCounter(tokens.reqSeq),
      hasteSession: tokens.hasteSession,
      rev: tokens.rev,
      spinR: tokens.spinR,
      spinB: tokens.spinB,
      spinT: tokens.spinT,
      dyn: tokens.dyn,
      csr: tokens.csr,
      hsi: tokens.hsi,
    },
    ...(request.businessId !== undefined ? { businessId: request.businessId } : {}),
    ...(request.analyticsTags !== undefined ? { analyticsTags: request.analyticsTags } : {}),
    ...(request.extraHeaders !== undefined ? { extraHeaders: request.extraHeaders } : {}),
    timeoutMs: normalizeTimeoutMs(request.timeoutMs, defaultTimeoutMs),
  };
}

function parseEvaluatedWireResponse(raw: unknown, operationKey: string): RawWireResponse {
  if (!isRecord(raw)) {
    throw new MetaGraphError({ category: 'parse', message: 'Browser transport returned a non-object response envelope', operationKey });
  }
  const status = readNumber(raw, 'status');
  if (status === undefined) {
    throw new MetaGraphError({ category: 'parse', message: 'Browser transport response missing numeric HTTP status', operationKey });
  }
  if (!Object.hasOwn(raw, 'body') || raw['body'] === undefined) {
    throw new MetaGraphError({ category: 'parse', message: 'Browser transport response missing body payload', operationKey });
  }
  const finalUrl = readString(raw, 'finalUrl');
  return { status, body: raw['body'], ...(finalUrl !== undefined ? { finalUrl } : {}) };
}

function normalizeHarvestedTokens(raw: unknown): Partial<TokenBundle> {
  if (!isRecord(raw)) return {};
  const tokens: Record<string, string | number> = {};
  for (const key of STRING_TOKEN_KEYS) {
    if (isForbiddenKey(key)) continue;
    const value = readString(raw, key);
    if (value !== undefined && value.length > 0) tokens[key] = value;
  }
  const reqSeq = readNumber(raw, 'reqSeq');
  if (reqSeq !== undefined && reqSeq >= 1) tokens['reqSeq'] = Math.floor(reqSeq);
  const fetchedAt = readNumber(raw, 'fetchedAt');
  if (fetchedAt !== undefined) tokens['fetchedAt'] = fetchedAt;
  return tokens;
}

/** `PageDriver`-backed transport dispatching in-page XHR or Relay network calls. */
export class BrowserTransport implements TransportAdapter {
  readonly name = 'browser' as const;
  private readonly page: PageDriver;
  private readonly profile: WireProfile;
  private readonly logger: Logger;
  private readonly timeoutMs: number;

  constructor(options: BrowserTransportOptions) {
    this.page = options.page;
    this.profile = options.profile ?? DEFAULT_WIRE_PROFILE;
    this.logger = options.logger ?? NOOP_LOGGER;
    this.timeoutMs = normalizeTimeoutMs(options.timeoutMs);
  }

  /** Dispatches a GraphQL request inside the page via `relay` or `xhr` strategy. */
  async send(request: GraphRequest, context: SessionContext, signal?: AbortSignal): Promise<RawWireResponse> {
    if (signal?.aborted) throw createAbortError('Browser transport request aborted', request.operationKey);
    const strategy = request.browserStrategy ?? 'xhr';
    if (strategy === 'relay' && context.anonymous) {
      throw new MetaGraphError({
        category: 'validation',
        operationKey: request.operationKey,
        message: 'Anonymous execution is not supported with relay browser strategy',
      });
    }
    const script = strategy === 'relay' ? buildRelayDispatchScript(this.profile) : buildXhrDispatchScript(this.profile);
    const payload = buildDispatchPayload(request, context, this.profile, this.timeoutMs);
    try {
      const raw = await raceWithAbort(
        this.page.evaluate<unknown, readonly [Readonly<Record<string, unknown>>]>(script, [payload]),
        signal,
        () => createAbortError('Browser transport request aborted', request.operationKey),
      );
      return parseEvaluatedWireResponse(raw, request.operationKey);
    } catch (error: unknown) {
      if (error instanceof MetaGraphError) throw error;
      if (signal?.aborted) throw createAbortError('Browser transport request aborted', request.operationKey);
      this.logger.warn('[metagraph:browser] Dispatch failed', { operationKey: request.operationKey, strategy });
      throw new MetaGraphError({
        category: 'network',
        message: error instanceof Error ? error.message : 'Browser transport dispatch failed',
        operationKey: request.operationKey,
        cause: error,
      });
    }
  }

  /** Harvests live cookies and runtime session tokens from the active `PageDriver`. */
  harvestSession(signal?: AbortSignal, channel?: SessionChannel): Promise<HarvestedBrowserSession>;
  harvestSession(options?: HarvestSessionOptions): Promise<HarvestedBrowserSession>;
  async harvestSession(
    signalOrOptions?: AbortSignal | HarvestSessionOptions,
    channelArg?: SessionChannel,
  ): Promise<HarvestedBrowserSession> {
    const { signal, channel } = resolveHarvestArgs(signalOrOptions, channelArg);
    if (signal?.aborted) throw createAbortError('Browser session harvest aborted');
    const cookieUrls =
      channel === 'business'
        ? [this.profile.origins.business, this.profile.origins.web]
        : [this.profile.origins.web];
    const cookies = await raceWithAbort(
      this.page.cookies(cookieUrls),
      signal,
      () => createAbortError('Browser session harvest aborted'),
    );
    if (signal?.aborted) throw createAbortError('Browser session harvest aborted');
    const rawTokens = await raceWithAbort(
      this.page.evaluate<unknown>(buildTokenHarvestScript(this.profile)),
      signal,
      () => createAbortError('Browser session harvest aborted'),
    );
    return { cookies, tokens: normalizeHarvestedTokens(rawTokens) };
  }
}
