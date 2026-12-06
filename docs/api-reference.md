# API Reference

All runtime values and TypeScript types are exported from the root package entrypoint (`metagraph`). The subpath `metagraph/cli` exposes the standalone CLI binary (`metagraph`).

**Contents:** [Entrypoint](#entrypoint-createmetagraphoptions) &middot; [Execution](#execution-graphexecutor) &middot; [Registry](#registry-operationregistry) &middot; [Sessions](#sessions-sessionstore--cookiejar) &middot; [Transports & Drivers](#transports--host-drivers) &middot; [Protocol & Errors](#protocol--errors) &middot; [Utilities](#utilities)

---

## Entrypoint: `createMetaGraph(options?)`

Async factory that wires `WireProfile`, `OperationRegistry`, `SessionStore`, `HttpTransport`, optional `BrowserTransport` + `LiveDiscovery`, and `GraphExecutor`.

```ts
function createMetaGraph(options?: MetaGraphOptions): Promise<MetaGraphClient>;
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
| `executor` | `GraphExecutor` | Underlying execution coordinator |
| `execute` | `<T = unknown>(opKey: string, variables?: Readonly<Record<string, unknown>>, options?: ExecuteOptions) => Promise<ExecutionResult<T>>` | Shorthand for `executor.execute(...)` |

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

- **`HttpTransport`** (`new HttpTransport(options?: HttpTransportOptions)`) — Implements `TransportAdapter` (`name: 'http'`) plus `fetchPage(...) => Promise<FetchedPageResponse>`.
- **`BrowserTransport`** (`new BrowserTransport(options: BrowserTransportOptions)`) — Implements `TransportAdapter` (`name: 'browser'`) plus `harvestSession(options?: HarvestSessionOptions) => Promise<HarvestedBrowserSession>`.
- **`NOOP_LOGGER`** — Silent default `Logger` implementation.
- **Types:** `TransportAdapter`, `TransportMode`, `GraphRequest`, `PageDriver`, `Logger`, `MailInbox`, `MailMessage`, `ProxyConfig`, `DomainModules`.

---

## Protocol & Errors

- **`DEFAULT_WIRE_PROFILE`** (`WireProfile`) & **`mergeWireProfile(override?: WireProfileOverride): WireProfile`** — See [Wire Profile](wire-profile.md) for every field and default.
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

[Prev: Error Handling](error-handling.md) &middot; [Next: CLI Reference](cli-reference.md)
