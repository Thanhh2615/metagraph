import {
  createApiModules, type AccountApi, type ApiModules, type AuthApi, type BusinessApi, type CommentApi,
  type FriendApi, type GroupApi, type LivestreamApi, type PageApi, type PostApi, type ReactionApi,
  type RecoveryApi, type SettingApi, type ShareApi, type StoryApi, type UploadApi, type UtilsApi,
} from './api/index.js';
import { MetaGraphError } from './core/protocol/errors.js';
import { mergeWireProfile, type WireProfile, type WireProfileOverride } from './core/protocol/wire-profile.js';
import { CookieJar, type PageCookie } from './core/session/cookie-jar.js';
import { type SessionChannel, SessionStore, type SessionFetcher } from './core/session/session-store.js';
import type { TokenBundle } from './core/session/token-extractor.js';
import { BrowserTransport } from './core/transport/browser-transport.js';
import {
  type CaptchaSolver, type Logger, type MailInbox, NOOP_LOGGER,
  type PageDriver, type PhoneVerifier, type ProxyConfig, type TransportMode,
} from './core/transport/contracts.js';
import { type ExecuteOptions, type ExecutionResult, GraphExecutor } from './core/transport/graph-executor.js';
import { HttpTransport } from './core/transport/http-transport.js';
import { createDomains, type DomainContext, type DomainModules } from './domains/index.js';
import { LiveDiscovery } from './registry/live-discovery.js';
import { OperationRegistry } from './registry/operation-registry.js';
import type { RegistryOptions } from './registry/types.js';

/** Top-level configuration options accepted by `MetaGraph.create` and `createMetaGraph`. */
export interface MetaGraphOptions {
  readonly session?: {
    readonly cookies?: string | readonly PageCookie[];
    readonly actorId?: string;
    readonly tokenTtlMs?: number;
  };
  readonly mode?: TransportMode;
  readonly drivers?: {
    readonly page?: PageDriver;
    readonly logger?: Logger;
    readonly mailInbox?: MailInbox;
    readonly phoneVerifier?: PhoneVerifier;
    readonly captchaSolver?: CaptchaSolver;
  };
  readonly proxy?: ProxyConfig;
  readonly registry?: RegistryOptions & {
    readonly autoDiscover?: boolean;
    readonly syncOnInit?: boolean;
    readonly discoveryTimeoutMs?: number;
  };
  readonly wireProfile?: WireProfileOverride;
  readonly timeoutMs?: number;
  readonly maxRetries?: number;
}

/** Public SDK client contract exposing runtime internals, backwards-compatible `domains`, and 16 top-level `*Api` modules. */
export interface MetaGraphClient extends ApiModules {
  readonly profile: WireProfile;
  readonly registry: OperationRegistry;
  readonly session: SessionStore;
  readonly httpTransport: HttpTransport;
  readonly executor: GraphExecutor;
  readonly domains: DomainModules;
  execute<T = unknown>(
    operationKey: string,
    variables?: Readonly<Record<string, unknown>>,
    options?: ExecuteOptions,
  ): Promise<ExecutionResult<T>>;
}

/** Main OOP SDK client wiring registry, session, transport, executor, `domains`, and 16 top-level `*Api` instances. */
export class MetaGraph implements MetaGraphClient {
  public readonly profile: WireProfile;
  public readonly registry: OperationRegistry;
  public readonly session: SessionStore;
  public readonly httpTransport: HttpTransport;
  public readonly executor: GraphExecutor;
  public readonly domains: DomainModules;

  public readonly auth: AuthApi;
  public readonly account: AccountApi;
  public readonly setting: SettingApi;
  public readonly upload: UploadApi;
  public readonly post: PostApi;
  public readonly comment: CommentApi;
  public readonly reaction: ReactionApi;
  public readonly share: ShareApi;
  public readonly story: StoryApi;
  public readonly group: GroupApi;
  public readonly page: PageApi;
  public readonly friend: FriendApi;
  public readonly business: BusinessApi;
  public readonly recovery: RecoveryApi;
  public readonly livestream: LivestreamApi;
  public readonly utils: UtilsApi;

  public constructor(parts: {
    readonly profile: WireProfile;
    readonly registry: OperationRegistry;
    readonly session: SessionStore;
    readonly httpTransport: HttpTransport;
    readonly executor: GraphExecutor;
    readonly domains: DomainModules;
  }) {
    this.profile = parts.profile;
    this.registry = parts.registry;
    this.session = parts.session;
    this.httpTransport = parts.httpTransport;
    this.executor = parts.executor;
    this.domains = parts.domains;

    const api = createApiModules(parts.domains);
    this.auth = api.auth;
    this.account = api.account;
    this.setting = api.setting;
    this.upload = api.upload;
    this.post = api.post;
    this.comment = api.comment;
    this.reaction = api.reaction;
    this.share = api.share;
    this.story = api.story;
    this.group = api.group;
    this.page = api.page;
    this.friend = api.friend;
    this.business = api.business;
    this.recovery = api.recovery;
    this.livestream = api.livestream;
    this.utils = api.utils;
  }

  /** Bootstraps a complete `MetaGraph` client with registry, session, transport, executor, and all `*Api` modules. */
  public static create(options?: MetaGraphOptions): Promise<MetaGraph> {
    return createMetaGraph(options);
  }

  /** Bound operation executor preserved across destructuring (`const { execute } = client`). */
  public readonly execute = <T = unknown>(
    operationKey: string,
    variables?: Readonly<Record<string, unknown>>,
    executeOptions?: ExecuteOptions,
  ): Promise<ExecutionResult<T>> => this.executor.execute<T>(operationKey, variables, executeOptions);
}

function pickRegistryOptions(reg: MetaGraphOptions['registry'], logger: Logger): RegistryOptions | undefined {
  const effectiveLogger = reg?.logger ?? (logger !== NOOP_LOGGER ? logger : undefined);
  if (reg === undefined) {
    return effectiveLogger !== undefined ? { logger: effectiveLogger } : undefined;
  }
  return {
    ...(reg.bundled !== undefined ? { bundled: reg.bundled } : {}),
    ...(reg.bundledDir !== undefined ? { bundledDir: reg.bundledDir } : {}),
    ...(reg.overrideFile !== undefined ? { overrideFile: reg.overrideFile } : {}),
    ...(reg.persistOverrideFile !== undefined ? { persistOverrideFile: reg.persistOverrideFile } : {}),
    ...(reg.remote !== undefined ? { remote: reg.remote } : {}),
    ...(reg.onOperationUpdated !== undefined ? { onOperationUpdated: reg.onOperationUpdated } : {}),
    ...(effectiveLogger !== undefined ? { logger: effectiveLogger } : {}),
    ...(reg.now !== undefined ? { now: reg.now } : {}),
  };
}

function hasUsableTokens(tokens: Partial<TokenBundle>, requireCsrf: boolean): boolean {
  if (tokens.csrfToken !== undefined && tokens.csrfToken.length > 0) return true;
  return !requireCsrf && tokens.lsdToken !== undefined && tokens.lsdToken.length > 0;
}

async function tryHarvestBrowser(
  browserTransport: BrowserTransport,
  channel: SessionChannel,
  requireCsrf: boolean,
  signal?: AbortSignal,
): Promise<
  | { readonly done: true; readonly payload: { readonly cookies: readonly PageCookie[]; readonly tokens: Partial<TokenBundle> } }
  | { readonly done: false; readonly cookies?: readonly PageCookie[] }
> {
  try {
    const harvested = await browserTransport.harvestSession({
      channel,
      ...(signal !== undefined ? { signal } : {}),
    });
    if (hasUsableTokens(harvested.tokens, requireCsrf)) {
      return { done: true, payload: { cookies: harvested.cookies, tokens: harvested.tokens } };
    }
    return { done: false, cookies: harvested.cookies };
  } catch (error: unknown) {
    if (signal?.aborted || (error instanceof MetaGraphError && error.category === 'aborted')) throw error;
    return { done: false };
  }
}

function mergeFetchCookieHeader(cookieHeader: string, harvested?: readonly PageCookie[]): string {
  if (harvested === undefined || harvested.length === 0) return cookieHeader;
  const jar = CookieJar.fromInput(cookieHeader);
  jar.mergeCookies(harvested);
  return jar.toHeaderString();
}

function createSessionFetcher(
  profile: WireProfile,
  httpTransport: HttpTransport,
  browserTransport?: BrowserTransport,
): SessionFetcher {
  return async (channel, cookieHeader, signal, anonymous = false) => {
    let harvestedCookies: readonly PageCookie[] | undefined;
    if (!anonymous && browserTransport !== undefined) {
      const browserResult = await tryHarvestBrowser(browserTransport, channel, true, signal);
      if (browserResult.done) return browserResult.payload;
      harvestedCookies = browserResult.cookies;
    }
    const origin = channel === 'business' ? profile.origins.business : profile.origins.web;
    const effectiveCookieHeader = anonymous ? '' : mergeFetchCookieHeader(cookieHeader, harvestedCookies);
    const pageRes = await httpTransport.fetchPage(`${origin}/`, effectiveCookieHeader, signal);
    return {
      html: pageRes.html,
      setCookies: pageRes.setCookies,
      finalUrl: pageRes.finalUrl,
      ...(!anonymous && harvestedCookies !== undefined && harvestedCookies.length > 0 ? { cookies: harvestedCookies } : {}),
    };
  };
}

/** Bootstraps a complete `MetaGraph` client with registry, session, transport, executor, `domains`, and `*Api` modules. */
export async function createMetaGraph(options?: MetaGraphOptions): Promise<MetaGraph> {
  const profile = mergeWireProfile(options?.wireProfile);
  const logger = options?.drivers?.logger ?? NOOP_LOGGER;
  const registry = await OperationRegistry.create(pickRegistryOptions(options?.registry, logger));
  if (options?.registry?.syncOnInit === true) await registry.syncRemote();

  const httpTransport = new HttpTransport({
    profile,
    logger,
    ...(options?.proxy !== undefined ? { proxy: options.proxy } : {}),
    ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options?.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
  });

  const page = options?.drivers?.page;
  const browserTransport = page !== undefined
    ? new BrowserTransport({ page, profile, logger, ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}) })
    : undefined;
  const discovery = page !== undefined
    ? new LiveDiscovery({
        page,
        profile,
        logger,
        ...(options?.registry?.discoveryTimeoutMs !== undefined ? { timeoutMs: options.registry.discoveryTimeoutMs } : {}),
      })
    : undefined;

  const session = new SessionStore({
    profile,
    fetcher: createSessionFetcher(profile, httpTransport, browserTransport),
    allowCookieBootstrap: browserTransport !== undefined,
    ...(options?.session?.cookies !== undefined ? { cookies: options.session.cookies } : {}),
    ...(options?.session?.actorId !== undefined ? { actorId: options.session.actorId } : {}),
    ...(options?.session?.tokenTtlMs !== undefined ? { tokenTtlMs: options.session.tokenTtlMs } : {}),
  });

  const executor = new GraphExecutor({
    registry,
    session,
    httpTransport,
    profile,
    logger,
    ...(browserTransport !== undefined ? { browserTransport } : {}),
    ...(discovery !== undefined ? { discovery } : {}),
    ...(options?.mode !== undefined ? { mode: options.mode } : {}),
    ...(options?.registry?.autoDiscover !== undefined ? { autoDiscover: options.registry.autoDiscover } : {}),
  });

  const domainContext: DomainContext = {
    executor,
    profile,
    session,
    http: httpTransport,
    logger,
    ...(page !== undefined ? { page } : {}),
    ...(options?.drivers?.mailInbox !== undefined ? { mailInbox: options.drivers.mailInbox } : {}),
    ...(options?.drivers?.phoneVerifier !== undefined ? { phoneVerifier: options.drivers.phoneVerifier } : {}),
    ...(options?.drivers?.captchaSolver !== undefined ? { captchaSolver: options.drivers.captchaSolver } : {}),
  };

  return new MetaGraph({
    profile,
    registry,
    session,
    httpTransport,
    executor,
    domains: createDomains(domainContext),
  });
}
