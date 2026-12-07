# API Reference

All root runtime values and TypeScript types are exported from `'metagraph'`. Subpaths expose `'metagraph/mobile'`, `'metagraph/e2ee'`, and the standalone binary `'metagraph/cli'`. For task-oriented guides, see [Web Domains](domains.md) and [Mobile & E2EE](mobile-and-e2ee.md).

**Contents:** [Entrypoint (`metagraph`)](#entrypoint-createmetagraphoptions) &middot; [Domains & Shared Seams](#domains--shared-seams) &middot; [Execution](#execution-graphexecutor) &middot; [Registry](#registry-operationregistry) &middot; [Sessions](#sessions-sessionstore--cookiejar) &middot; [Transports & Drivers](#transports--host-drivers) &middot; [Protocol & Errors](#protocol--errors) &middot; [Utilities](#utilities) &middot; [Mobile (`metagraph/mobile`)](#mobile-subpath-metagraphmobile) &middot; [E2EE (`metagraph/e2ee`)](#e2ee-subpath-metagraphe2ee)

---

## Entrypoint: `createMetaGraph(options?)`

`MetaGraph.create(options?)` (and its equivalent async factory `createMetaGraph(options?)`) returns a `MetaGraph` instance (`implements MetaGraphClient`) that wires `WireProfile`, `OperationRegistry`, `SessionStore`, `HttpTransport`, optional `BrowserTransport` + `LiveDiscovery`, `GraphExecutor`, all 16 familiar top-level `*Api` modules, and the 12 underlying facades on `client.domains`.

```ts
class MetaGraph implements MetaGraphClient {
  constructor(parts: {
    readonly profile: WireProfile;
    readonly registry: OperationRegistry;
    readonly session: SessionStore;
    readonly httpTransport: HttpTransport;
    readonly executor: GraphExecutor;
    readonly domains: DomainModules;
  });
  static create(options?: MetaGraphOptions): Promise<MetaGraph>;
  readonly profile: WireProfile;
  readonly registry: OperationRegistry;
  readonly session: SessionStore;
  readonly httpTransport: HttpTransport;
  readonly executor: GraphExecutor;
  readonly domains: DomainModules;
  readonly execute: MetaGraphClient['execute'];
  // Plus all 16 top-level ApiModules properties (`auth`, `account`, ..., `utils`)
}

function createMetaGraph(options?: MetaGraphOptions): Promise<MetaGraph>;
```

### `MetaGraphOptions`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `wireProfile` | `WireProfileOverride` | `DEFAULT_WIRE_PROFILE` | Section-level override for origins, paths, headers, form/cookie keys, runtime modules, regexes |
| `mode` | `TransportMode` (`'http' \| 'browser' \| 'auto'`) | `'auto'` | `auto` sends over HTTP unless `spec.transport === 'browser'` |
| `session.cookies` | `string \| readonly PageCookie[]` | `undefined` | Optional when `drivers.page` is supplied (cold-start cookie bootstrap activates automatically) |
| `session.actorId` | `string` | `undefined` | Explicit active actor override (takes precedence over cookies) |
| `session.tokenTtlMs` | `number` | `300_000` | Cached `TokenBundle` TTL in milliseconds (5 minutes) |
| `drivers.page` | `PageDriver` | `undefined` | Browser adapter enabling `BrowserTransport` and `LiveDiscovery` |
| `drivers.logger` | `Logger` | `NOOP_LOGGER` | Structured logger (`debug`, `info`, `warn`, `error`) |
| `drivers.mailInbox` | `MailInbox` | `undefined` | Optional async mailbox driver for verification workflows |
| `drivers.phoneVerifier` | `PhoneVerifier` | `undefined` | Optional SMS number allocator/poller for recovery verification |
| `drivers.captchaSolver` | `CaptchaSolver` | `undefined` | Optional captcha solver driver for auth/recovery challenges |
| `proxy` | `ProxyConfig` | `undefined` | HTTP/HTTPS/SOCKS proxy settings (`insecureTls` defaults to `false`, `forceIpv4` to `true`) |
| `registry` | `RegistryOptions & { autoDiscover?: boolean; syncOnInit?: boolean; discoveryTimeoutMs?: number }` | bundled `registry/` | Bundled map/dir, local/remote overrides, `persistOverrideFile`, `onOperationUpdated` |
| `timeoutMs` | `number` | `30_000` | Default per-request timeout in milliseconds |
| `maxRetries` | `number` | `2` | Query-only transient retry cap (mutations never auto-retry) |

### `MetaGraphClient`

| Member | Type | Description |
| --- | --- | --- |
| `profile` | `WireProfile` | Resolved immutable wire profile |
| `registry` | `OperationRegistry` | 3-layer operation manifest store |
| `session` | `SessionStore` | Cookie jar, actor context, and token cache |
| `httpTransport` | `HttpTransport` | Underlying pure-Node HTTP transport |
| `executor` | `GraphExecutor` | Underlying execution coordinator |
| `domains` | `DomainModules` | Bound facades for all 12 web domains (`auth`..`livestream`) |
| `auth`, `account`, `setting`, `upload`, `post`, `comment`, `reaction`, `share`, `story`, `group`, `page`, `friend`, `business`, `recovery`, `livestream`, `utils` | `ApiModules` (`*Api` classes) | Familiar top-level OOP facades delegating directly to `domains` |
| `execute` | `<T = unknown>(opKey: string, variables?: Readonly<Record<string, unknown>>, options?: ExecuteOptions) => Promise<ExecutionResult<T>>` | Shorthand for `executor.execute(...)` |

### Top-Level OOP API Modules (`ApiModules`)

`createApiModules(domains: DomainModules): ApiModules` instantiates all 16 top-level `*Api` wrapper classes exposed directly on `MetaGraph`:

| Client Property | Class | Backing Domain(s) |
| --- | --- | --- |
| `client.auth` | `AuthApi` | `domains.auth` |
| `client.account` | `AccountApi` | `domains.account` |
| `client.setting` | `SettingApi` | `domains.account` |
| `client.upload` | `UploadApi` | `domains.media` |
| `client.post` | `PostApi` | `domains.posts` |
| `client.comment` | `CommentApi` | `domains.comments` |
| `client.reaction` | `ReactionApi` | `domains.interactions` |
| `client.share` | `ShareApi` | `domains.interactions` |
| `client.story` | `StoryApi` | `domains.interactions`, `domains.posts` |
| `client.group` | `GroupApi` | `domains.groups` |
| `client.page` | `PageApi` | `domains.pages` |
| `client.friend` | `FriendApi` | `domains.friends` |
| `client.business` | `BusinessApi` | `domains.business` |
| `client.recovery` | `RecoveryApi` | `domains.recovery` |
| `client.livestream` | `LivestreamApi` | `domains.livestream` |
| `client.utils` | `UtilsApi` | `domains.account`, `domains.media`, `domains.interactions`, text helpers |

> [!NOTE]
> `MetaGraphClient` extends `ApiModules` (manual `MetaGraphClient` implementers or mocks must supply all 16 `*Api` properties; `createMetaGraph()` / `MetaGraph.create()` callers stay backwards-compatible). Methods on `*Api` classes are standard OOP prototype methods and must be called with their receiver (`client.post.postToPersonal(...)`), whereas `client.execute` and `client.domains.*` remain pre-bound for destructuring.

---

## Domains & Shared Seams

`createDomains(ctx: DomainContext): DomainModules` constructs all 12 domain facades on `client.domains`. Every domain is also re-exported as a tree-shakeable namespace, bound factory, and interface from `'metagraph'` (see [Web Domains](domains.md) for methods & inputs):

| Namespace | Bound Factory | Facade Type |
| --- | --- | --- |
| `auth` | `createAuthDomain` | `AuthDomain` |
| `account` | `createAccountDomain` | `AccountDomain` |
| `media` | `createMediaDomain` | `MediaDomain` |
| `posts` | `createPostsDomain` | `PostsDomain` |
| `comments` | `createCommentsDomain` | `CommentsDomain` |
| `interactions` | `createInteractionsDomain` | `InteractionsDomain` |
| `groups` | `createGroupsDomain` | `GroupsDomain` |
| `pages` | `createPagesDomain` | `PagesDomain` |
| `friends` | `createFriendsDomain` | `FriendsDomain` |
| `business` | `createBusinessDomain` | `BusinessDomain` |
| `recovery` | `createRecoveryDomain` | `RecoveryDomain` |
| `livestream` | `createLivestreamDomain` | `LivestreamDomain` |

### Shared Domain Helpers & Types

- **Context & Guards (`DomainContext`, `DomainCallOptions`, `DomainExecutor`, `ConnectionSlice`):** `toExecuteOptions`, `requireNonEmpty`, `requirePositiveId`, `readPath`, `sleepAbortable`, `extractConnection`, `parseCompactCount`.
- **Pagination (`CursorPageResult`, `PaginateCursorOptions`, `PaginateCursorResult`):** `paginateCursor`.
- **Feedback IDs (`CommentIdentity`, `NormalizeCommentOptions`):** `encodeFeedbackId`, `decodeFeedbackId`, `extractFeedbackId`, `encodeApprovalTargetId`, `normalizeCommentIdentity`.
- **Text, Spintax & Mentions (`FormattedCommentMessage`, `MentionNameResolver`, `MentionRange`, `SpinTextOptions`):** `formatCommentMessage`, `spinText`, `buildMentionMessage`, `extractMentionIds`, `toRichTextBlocks`, `convertDigitsToKeycaps`, `createClientMutationId`.

---

## Execution: `GraphExecutor`

Low-level coordinator accepting injected seams directly (ideal for unit tests and custom transports).

### `GraphExecutorOptions`

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `registry` | `OperationRegistry` | *(required)* | Operation manifest store |
| `session` | `SessionStore` | *(required)* | Session and token store |
| `httpTransport` | `TransportAdapter` | *(required)* | Primary HTTP adapter |
| `browserTransport` | `TransportAdapter` | `undefined` | Optional browser adapter |
| `discovery` | `LiveDiscovery` | `undefined` | Optional live runtime discovery engine |
| `mode` | `TransportMode` | `'auto'` | Default transport routing mode |
| `autoDiscover` | `boolean` | `false` | Enables `LiveDiscovery` on pre-execution drift |
| `stripUnknownArguments` | `boolean` | `false` | Strips non-relay keys missing from `spec.argumentNames` |
| `maxFallbackDocIds` | `number` | `2` | Maximum backup IDs tried on `stale_operation` |
| `profile` | `WireProfile` | `DEFAULT_WIRE_PROFILE` | Wire profile used during parsing and variable assembly |
| `logger` | `Logger` | `NOOP_LOGGER` | Structured logger |

### `ExecuteOptions`

| Field | Type | Default | Description |
| --- | --- | --- | --- |
| `expectedActorId` | `string` | `undefined` | Throws `validation` before/after refresh if active actor differs |
| `anonymous` | `boolean` | `false` | Opt-in isolated anonymous execution (empty `Cookie`, `withCredentials = false`) |
| `transport` | `'http' \| 'browser'` | from `mode` / `spec` | Per-call transport override |
| `businessId` | `string` | `undefined` | Populates `profile.formKeys.businessId` when provided |
| `compress` | `boolean` | `false` | Gzip-compresses HTTP form body (`Content-Encoding: gzip`) |
| `timeoutMs` | `number` | client default | Per-call timeout override in milliseconds |
| `allowErrorFrames` | `boolean` | `false` | Returns upstream `errors` in `raw.errors` instead of throwing |
| `extraHeaders` | `Readonly<Record<string, string>>` | `undefined` | Extra HTTP headers (prototype keys skipped) |
| `signal` | `AbortSignal` | `undefined` | Cancels caller immediately without aborting sibling `SingleFlight` callers |

### `ExecutionResult<T>`

```ts
interface ExecutionResult<T = unknown> {
  readonly operationKey: string;
  readonly docId?: string;
  readonly transport: 'http' | 'browser';
  readonly data: T; // Extracted via spec.responsePaths when configured, else mergedData
  readonly raw: ParsedWireResponse;
  readonly healed: boolean; // true when fallbackDocIds or LiveDiscovery healed the call
}
```

---

## Registry: `OperationRegistry`

### Methods

| Method | Signature | Description |
| --- | --- | --- |
| `OperationRegistry.create` | `(options?: RegistryOptions) => Promise<OperationRegistry>` | Loads bundled manifest, local override, and cached remote envelope (restoring `fetchedAt`) |
| `resolve` | `(operationKey: string) => ResolvedOperation` | Merges `bundled -> override -> runtime`; throws `validation` if unknown |
| `has` | `(operationKey: string) => boolean` | Returns whether `operationKey` exists |
| `listKeys` | `() => string[]` | Sorted list of all registered operation keys |
| `getPresets` | `() => FlagPresetMap` | Merged bundled + override flag presets |
| `patch` | `(key: string, patch: Partial<OperationSpec>) => ResolvedOperation` | Applies runtime patch atomically (rolls back on invalid merge) |
| `recordDiscovery` | `(key: string, discovery: DiscoveryPatch) => Promise<ResolvedOperation>` | Updates runtime layer and queues serialized atomic write to `persistOverrideFile` |
| `promoteFallbackDocId` | `(key: string, docId: string) => ResolvedOperation` | Promotes a working fallback ID to active runtime `docId` |
| `exportOverrides` | `() => OverrideDocument` | Exports combined override + runtime delta (`schemaVersion: 1`) |
| `syncRemote` | `(force?: boolean) => Promise<'updated' \| 'not_modified' \| 'skipped' \| 'fallback'>` | Syncs remote manifest honoring `ttlMs` (default `3_600_000`) and `ETag` |

### Related Exports

- **`LiveDiscovery`** (`new LiveDiscovery(options: LiveDiscoveryOptions)`) — Single-flight browser module inspector (`timeoutMs` default `10_000`).
- **`buildOperationVariables(spec, presets, callerVariables?, options?: BuildVariablesOptions)`** — Pure variable assembler merging presets, `flagOverrides`, `defaults`, caller values, and `liveProvidedVariables`.
- **Validators:** `validatePresetDocument`, `validateManifestDocument`, `validateOverrideDocument`, `validateRegistryBundle` returning / throwing on `ValidationIssue` (`{ severity: 'error' | 'warning'; path: string; message: string }`).
- **Types:** `FlagValue`, `FlagPresetMap`, `OperationKind`, `OperationChannel`, `OperationTransport`, `BrowserDispatchStrategy`, `OperationSpec`, `ResolvedOperation`, `ManifestDocument`, `OverrideDocument`, `DiscoveryPatch`, `OperationUpdatedEvent`, `RegistryBundle`, `RegistryOptions`, `RemoteSyncConfig`, `RemoteFetchAdapter`, `BuildVariablesOptions`, `LiveDiscoveryOptions`, `ValidationIssue`.

---

## Sessions: `SessionStore` & `CookieJar`

### `SessionStore` (`new SessionStore(options?: SessionStoreOptions)`)

| Method | Signature | Description |
| --- | --- | --- |
| `getUserId` | `() => string \| undefined` | Primary account cookie (`profile.cookies.userId`) |
| `getActiveActorId` | `() => string \| undefined` | Resolves `actorIdOverride ?? activeActorCookie ?? userIdCookie` |
| `setActorId` | `(actorId: string \| undefined) => void` | Switches actor, invalidates cached tokens, and increments `cacheEpoch` |
| `updateCookies` | `(input: string \| readonly PageCookie[]) => void` | Merges cookies; invalidates cache when identity changes |
| `mergeSetCookieHeaders` | `(headers: readonly string[]) => void` | Applies HTTP response `Set-Cookie` headers |
| `getCookieHeader` | `() => string` | Deterministic sorted `Cookie` header |
| `nextRequestSeq` | `(channel: SessionChannel) => number` | Increments base-36 request sequence counter |
| `invalidate` | `(channel?: SessionChannel) => void` | Clears cached token bundle(s) and increments `cacheEpoch` |
| `ensureContext` | `(options: EnsureSessionOptions) => Promise<SessionContext>` | Returns cached or single-flight refreshed `SessionContext` |

**Types:** `SessionStoreOptions`, `EnsureSessionOptions`, `SessionContext`, `SessionChannel` (`'web' | 'business'`), `SessionFetcher`, `SessionFetchResult`, `TokenBundle`.

### `CookieJar`

- Static: `CookieJar.fromInput(input?: string | readonly PageCookie[], nowMs?: number): CookieJar`
- Instance: `get(name)`, `set(name, value)`, `delete(name)`, `mergeCookies(cookies, nowMs?)`, `mergeSetCookieHeaders(headers)`, `toHeaderString()`, `toArray()`, `isEmpty()`.
- Type: `PageCookie` (`{ name, value, domain?, path?, expires? }`).

---

## Transports & Host Drivers

- **`HttpTransport`** (`new HttpTransport(options?: HttpTransportOptions)`) — Implements `TransportAdapter` (`name: 'http'`), `fetchPage(...) => Promise<FetchedPageResponse>`, and `requestRaw(options: RawHttpRequestOptions) => Promise<RawWireResponse>`. Also exports `buildGraphFormBody`.
- **`BrowserTransport`** (`new BrowserTransport(options: BrowserTransportOptions)`) — Implements `TransportAdapter` (`name: 'browser'`) plus `harvestSession(options?: HarvestSessionOptions) => Promise<HarvestedBrowserSession>`.
- **`NOOP_LOGGER`** — Silent default `Logger` implementation.
- **Types:** `TransportAdapter`, `TransportMode`, `GraphRequest`, `RawHttpMethod`, `RawHttpRequestOptions`, `RawResponseType`, `PageDriver`, `Logger`, `MailInbox`, `MailMessage`, `PhoneVerifier`, `PhoneNumberAllocation`, `CaptchaSolver`, `CaptchaChallenge`, `ProxyConfig`.

---

## Protocol & Errors

- **`DEFAULT_WIRE_PROFILE`** (`WireProfile`), **`DEFAULT_HTML_TOKEN_PATTERNS`**, **`DEFAULT_TOKEN_PATTERNS`**, and **`mergeWireProfile(override?: WireProfileOverride): WireProfile`** — See [Wire Profile](wire-profile.md) for every field and default.
- **`parseWireResponse(raw: RawWireResponse, options?: ParseWireOptions): ParsedWireResponse`** — Strips anti-hijack prefix, rejects HTTP `>= 400` / HTML / empty `{ payload: {} }`, parses NDJSON or concatenated JSON, merges `@defer` / `@stream` patches safely, and surfaces numeric legacy error envelopes.
- **`extractByPaths<T = unknown>(root: unknown, paths?: readonly string[]): T`** — Resolves the first existing dot-notation path across `root`.
- **`MetaGraphError`** — Typed error class with `category: MetaGraphErrorCategory`, `code?`, `subcode?`, `httpStatus?`, `traceId?`, `operationKey?`, `retryable`, `preExecution`, `details?`.
- **Types:** `WireProfile`, `WireProfileOverride`, `RawWireResponse`, `ParsedWireResponse`, `ParseWireOptions`, `MetaGraphErrorCategory`, `MetaGraphErrorOptions`, `RawGraphError`.

---

## Utilities

| Export | Signature | Description |
| --- | --- | --- |
| `generateTotp` | `(secretBase32: string, options?: TotpOptions) => string` | RFC 6238 SHA-1 TOTP code generator (`node:crypto`); options: `timestampMs`, `periodSeconds` (`30`), `digits` (`6`) |
| `SingleFlight<T>` | `run(key, fn)`, `has(key)`, `size` | Keyed in-flight promise deduplicator |
| `getMimeType` | `(filePathOrExt: string) => string` | Maps file path or extension to MIME type |
| `getExtensionForMime` | `(mimeType: string) => string \| undefined` | Reverse MIME-to-extension lookup |

---

## Mobile Subpath (`metagraph/mobile`)

See [Mobile & E2EE Guide](mobile-and-e2ee.md#1-mobile-client-metagraphmobile) for usage examples and security guarantees.

| Subsystem | Exported Runtime Values | Exported Types |
| --- | --- | --- |
| Client & facade | `createMobileClient`, `MobileHttpClient`, `classifyMobileErrors`, `parseMobileFrames` | `MobileClient`, `MobileClientOptions`, `MobileGraphQLCallOptions`, `MobileRestCallOptions`, `MobileUploadCallOptions`, `MobileGetCallOptions`, `MobileBinaryCallOptions`, `MobileGraphPurpose`, `MobileRetryPolicy`, `MobileStopReason`, `MobileStopState`, `MobileOperationLookup` |
| Profile & devices | `DEFAULT_MOBILE_PROFILE`, `mergeMobileProfile`, `resolveMobileOperation`, `loadDeviceCatalog`, `pickRandomDevice`, `generateMobileUserAgent` | `MobileWireProfile`, `MobileWireProfileOverride`, `MobileDeviceProfile`, `MobileUserAgentOptions` |
| Auth & password crypto | `fetchPasswordKey`, `loginScreenFlow`, `loginRestFlow`, `getSessionCookies`, `switchProfile`, `encryptMobilePasswordV1`, `encryptMobilePasswordV2`, `parseMobilePasswordEnvelope`, `parseScreenResponse`, `extractActionName`, `extractScreenActionString`, `extractTwoFactorContext` | `MobileCredentials`, `MobileLoginResult`, `MobileSessionCookie`, `MobileSessionCookiesResult`, `MobilePasswordKey`, `MobilePasswordEncryptOptions`, `ParsedMobilePasswordEnvelope`, `ParsedScreenResponse`, `MobileErrorAttribution`, `MobileErrorClass`, `MobileScreenFunction`, `MobileScreenState`, `MobileScreenEmbeddedPayload`, `MobileScreenProp`, `TwoFactorFlowContext` |
| Account, friends, posts, media | `getCurrentUser`, `sendFriendRequest`, `captureSafeMediaFile`, `hasSymlinkAncestor`, `uploadPhoto`, `uploadPhotoBatch`, `uploadVideoStart`, `connectVideoUploadServer`, `uploadVideoChunk`, `uploadVideoTransfer`, `uploadVideoComplete`, `getRankerRequestId`, `createPersonalPost`, `cleanupVerifiedMedia` | `MobileCurrentUser`, `MobileFriendRequestResult`, `MobileFileIdentity`, `MobilePhotoAttachment`, `MobilePostPrivacy`, `MobileCreatePostInput`, `MobileCreatePostResult`, `MobileCleanupOutcome`, `MobileUploadPhotoInput`, `MobileUploadPhotoResult`, `MobileMediaBatchResult`, `MobileUploadVideoResult`, `MobileVideoStartOptions`, `MobileVideoStartResult`, `MobileVideoConnectOptions`, `MobileVideoConnectResult`, `MobileVideoChunkOptions`, `MobileVideoChunkResult`, `MobileVideoTransferOptions`, `MobileVideoTransferResult`, `MobileVideoMetadata` |

---

## E2EE Subpath (`metagraph/e2ee`)

See [Mobile & E2EE Guide](mobile-and-e2ee.md#2-e2ee-messaging-metagraphe2ee) for usage examples and optional peer dependency setup (`ws`, `libsignal`).

| Subsystem | Exported Runtime Values | Exported Types |
| --- | --- | --- |
| Channel & delivery | `createE2EEChannel`, `E2EEChannel`, `RETRY_JOURNAL_MAX_BYTES`, `RETRY_JOURNAL_MAX_ENTRIES`, `RETRY_JOURNAL_TTL_MS`, `RetryJournal`, `canonicalDeviceJid`, `classifyDeviceFailure`, `computeParticipantHash` | `E2EEChannelOptions`, `E2EEConnectOptions`, `E2EESendMediaOptions`, `E2EESendResult`, `ChatState`, `DeviceCoverage`, `DeviceFailure`, `DeviceFailureStage`, `DeviceSnapshot`, `MessageFanout`, `ReplyToMeta`, `RetryEntry`, `RetryJournalOptions` |
| Profile, JID & token dict | `DEFAULT_E2EE_PROFILE`, `mergeE2EEProfile`, `BINARY_TAG`, `DEFAULT_TOKEN_DICTIONARY`, `buildReverseTokenLookup`, `loadTokenDictionary`, `validateTokenDictionary`, `formatProtocolAddress`, `jidToProtocolAddress`, `normalizeThreadToJid`, `parsePeerJid`, `samePeerDevice`, `samePeerUser`, `toBarePeerJid`, `uniqueJids` | `E2EEWireProfile`, `E2EEWireProfileOverride`, `E2EEMediaHkdfInfo`, `E2EERegistrationProfile`, `TokenDictionary`, `ReverseTokenLookup`, `ParsedPeerJid`, `ProtocolAddressParts` |
| Binary XML & Protobuf | `BinaryDecoder`, `findChildNode`, `findDescendantNode`, `parseDeviceListNode`, `parsePreKeyBundleNode`, `unmarshalNode`, `buildUnifiedSessionId`, `encodeIq`, `encodeKeepAlive`, `encodeNode`, `encodePackedString`, `encodePreKeyUpload`, `encodePresenceAvailable`, `encodePrimingNode`, `encodeSetPassive`, `marshalNode`, `ProtoWriter`, `encodeAudioMessage`, `encodeClientPayload`, `encodeDocumentMessage`, `encodeImageMessage`, `encodeMessageApplication`, `encodeMessageTransport`, `encodeSignedIdentityList`, `encodeTextMessage`, `encodeVideoMessage`, `readLengthDelimitedField` | `BinaryDecoderOptions`, `BinaryEncoderOptions`, `BinaryNode`, `BinaryNodeContent`, `EncodableNodeContent`, `ClientPayloadOptions` |
| Noise, Signal & media crypto | `KEEPALIVE_FRAME`, `MAX_NOISE_COUNTER`, `MAX_NOISE_FRAME_LENGTH`, `NoiseCipher`, `NoiseFrameReader`, `NoiseHandshake`, `buildNoiseNonce`, `computeX25519SharedSecret`, `deriveX25519PublicKey`, `encodeNoiseFrame`, `generateX25519KeyPair`, `performNoiseClientHandshake`, `performNoiseServerHandshake`, `E2EESocket`, `loadDefaultWebSocketFactory`, `DeviceKeyStore`, `generatePreKeys`, `generateSignedPreKey`, `loadDefaultSignalBackend`, `validatePeerBundle`, `withPeerLock`, `decryptE2EEMedia`, `encryptE2EEMedia`, `inferE2EEMediaType`, `uploadEncryptedMedia` | `KeyPairBytes`, `NoiseClientHandshakeOptions`, `NoiseClientHandshakeResult`, `NoiseFrameReaderOptions`, `NoiseServerHandshakeOptions`, `NoiseServerHandshakeResult`, `NoiseStreamIo`, `E2EESocketConnectOptions`, `E2EESocketOptions`, `WebSocketFactory`, `WebSocketLike`, `DeviceStateSnapshot`, `RawPreKeyBundle`, `SignalBackend`, `SignalSessionRecord`, `DecryptMediaOptions`, `EncryptMediaOptions`, `EncryptedMediaResult`, `MediaFields`, `MediaTypeKey`, `MediaUploadConfig`, `UploadEncryptedMediaParams`, `UploadedMediaResult` |

---

[Prev: Error Handling](error-handling.md) &middot; [Next: CLI Reference](cli-reference.md)
