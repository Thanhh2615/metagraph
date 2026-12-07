export {
  createMetaGraph,
  MetaGraph,
  type MetaGraphClient,
  type MetaGraphOptions,
} from './client.js';
export {
  AccountApi,
  AuthApi,
  BusinessApi,
  CommentApi,
  createApiModules,
  FriendApi,
  GroupApi,
  LivestreamApi,
  PageApi,
  PostApi,
  ReactionApi,
  RecoveryApi,
  SettingApi,
  ShareApi,
  StoryApi,
  UploadApi,
  UtilsApi,
  type ApiModules,
} from './api/index.js';
export * from './domains/index.js';
export { MetaGraphError, type MetaGraphErrorCategory, type MetaGraphErrorOptions, type RawGraphError } from './core/protocol/errors.js';
export { extractByPaths, parseWireResponse, type ParsedWireResponse, type ParseWireOptions, type RawWireResponse } from './core/protocol/response-parser.js';
export { DEFAULT_HTML_TOKEN_PATTERNS, DEFAULT_TOKEN_PATTERNS } from './core/protocol/default-patterns.js';
export { DEFAULT_WIRE_PROFILE, mergeWireProfile, type WireProfile, type WireProfileOverride } from './core/protocol/wire-profile.js';
export { CookieJar, type PageCookie } from './core/session/cookie-jar.js';
export {
  SessionStore, type EnsureSessionOptions, type SessionChannel, type SessionContext,
  type SessionFetcher, type SessionFetchResult, type SessionStoreOptions,
} from './core/session/session-store.js';
export type { TokenBundle } from './core/session/token-extractor.js';
export {
  BrowserTransport,
  type BrowserTransportOptions,
  type HarvestedBrowserSession,
  type HarvestSessionOptions,
} from './core/transport/browser-transport.js';
export {
  NOOP_LOGGER, type CaptchaChallenge, type CaptchaSolver, type GraphRequest, type Logger, type MailInbox,
  type MailMessage, type PageDriver, type PhoneNumberAllocation, type PhoneVerifier, type ProxyConfig,
  type TransportAdapter, type TransportMode,
} from './core/transport/contracts.js';
export { GraphExecutor, type ExecuteOptions, type ExecutionResult, type GraphExecutorOptions } from './core/transport/graph-executor.js';
export {
  buildGraphFormBody, HttpTransport, type FetchedPageResponse, type HttpTransportOptions,
  type RawHttpMethod, type RawHttpRequestOptions, type RawResponseType,
} from './core/transport/http-transport.js';
export { getExtensionForMime, getMimeType } from './core/utils/mime.js';
export { SingleFlight } from './core/utils/single-flight.js';
export { generateTotp, type TotpOptions } from './core/utils/totp.js';
export { LiveDiscovery, type LiveDiscoveryOptions } from './registry/live-discovery.js';
export { OperationRegistry } from './registry/operation-registry.js';
export { buildOperationVariables, type BuildVariablesOptions } from './registry/payload-builder.js';
export type {
  BrowserDispatchStrategy, DiscoveryPatch, FlagPresetMap, FlagValue, ManifestDocument,
  OperationChannel, OperationKind, OperationSpec, OperationTransport, OperationUpdatedEvent,
  OverrideDocument, RegistryBundle, RegistryOptions, RemoteFetchAdapter, RemoteSyncConfig, ResolvedOperation,
} from './registry/types.js';
export {
  validateManifestDocument, validateOverrideDocument, validatePresetDocument, validateRegistryBundle, type ValidationIssue,
} from './registry/validator.js';
