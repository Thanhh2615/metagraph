# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-08

### Added
- **Top-Level OOP Facade (`MetaGraph` & 16 `*Api` Modules):** Exposed the `MetaGraph` client class (`MetaGraph.create(options?)` and `createMetaGraph(options?)`) and `createApiModules(ctx: DomainContext)` providing 16 OOP API modules directly on `client` (`auth`, `account`, `setting`, `upload`, `post`, `comment`, `reaction`, `share`, `story`, `group`, `page`, `friend`, `business`, `recovery`, `livestream`, `utils`).
- **BigInt-Safe JSON Parsing (`parseJsonSafeBigInt`):** Preserves unquoted integers of 16+ digits as strings in `scanConcatenatedJson` and `resolveEntityIdFromUrl` (`share_scrape_data`), avoiding IEEE-754 precision loss on large entity IDs while leaving floats, scientific notation, and string literals intact.
- **Media URL Refresh & Batch Retry:** Added optional `refreshUrl` retry-once callback on `downloadMediaFromUrl` (`DownloadMediaOptions`) and exported `uploadAttachmentsWithRefresh<T>` for expired or failed media URLs (never retrying aborted requests).
- **Comment Target URL Guard (`isCurrentCommentTargetUrl`):** Added neutral HTTPS trusted-host permalink/query matching plus optional `navigateToTarget` skip-navigation and blank `attachmentSources` short-circuiting on `replyComment`.
- **Shared Domain Helpers:** Added `resolveOptionalActorId`, `requireActorId`, `parseHttpUrl`, `readLocationHeader`, and `followHttpRedirects` in `src/domains/_shared/context.ts`, replacing duplicated actor resolution and redirect-following helpers across domains.
- **Strict Test Typechecking & Packaging Guards:** Added `tsconfig.test.json` to `pnpm run typecheck`, `lint:fix` and `clean` scripts, `sideEffects: false`, `./package.json` export, `packageManager: "pnpm@12.18.0"`, strict consumer `.d.ts`/`.d.cts` CI checks (`skipLibCheck: false` without optional peers), tag-vs-version checks in `release.yml`, and extended `test/core/package-hygiene.test.ts` (ASCII/diacritic, private IPv4, relative Markdown link, and `dist/` optional-peer isolation checks).

### Changed
- **BREAKING — Eliminated Redundant Double-Facade Layer:** Removed `client.domains`, `DomainModules`, `createDomains`, every `create*Domain` factory, and every `*Domain` interface. All 16 `*Api` classes now bind directly to `DomainContext` (exposed as `client.domainContext`), while all 12 domain namespaces (`auth`, `account`, `media`, `posts`, `comments`, `interactions`, `groups`, `pages`, `friends`, `business`, `recovery`, `livestream`) remain exported as pure standalone function barrels.
- **Client Contract (`MetaGraphClient`):** Extended `MetaGraphClient` with `ApiModules` (16 `*Api` properties) and replaced `domains: DomainModules` with `domainContext: DomainContext`.
- **License:** Changed project license from `MIT` to `AGPL-3.0-only` ([LICENSE](LICENSE)) with dual commercial licensing option via maintainer contact; prior tagged releases (`v0.1.0`, `v0.2.0`) remain licensed under `MIT`.
- **Readable Module Formatting & Depth Policy:** Raised ESLint `max-depth` from `2` to `4` and `MAX_SOURCE_LINES` from `350` to `550` (`~500` LOC target), unpacked horizontally compressed source modules (`channel.ts`, `profile.ts`, `assets.ts`, `mobile/upload.ts`, `security.ts`, `scan.ts`), moved cohesive ICDC registration helpers into `src/e2ee/delivery-journal.ts`, and inlined single-use micro-helpers in `src/core/protocol/json-scanner.ts`.
- **Smaller Production Bundle:** Disabled published sourcemaps (`sourcemap: false`) and enabled `treeshake: true` in `tsup.config.ts`.

### Fixed
- **Photo Upload Format & Fallback Parity:** Split composer (`farr` + `source`/`profile_id`/`waterfallxapp`/`upload_id`) and UFI (`file`) multipart payloads, restored 3-endpoint fallback (`upload.photoUpload` -> `web.photoUpload` -> `web.commentUpload`), added explicit HTML response rejection and `sec-fetch-*`/`Origin`/`Referer`/`lsd` headers, and added optional `useBrowserUpload` with HTTP fallback.
- **Verified Browser Actor Switching:** Added optional `operationKey` override on `switchActor` and hardened browser navigation fallback to verify active actor cookies via `page.cookies()`, guard auth/checkpoint redirects, exit the `pageSwitchFallback` interstitial route to `${profile.origins.web}/`, merge synced cookies into `SessionStore`, and fail closed when cookies do not update.
- **Transient TLS/Network Classification:** Added `ERR_SSL_SSLV3_ALERT_CLOSE_NOTIFY`, `EPROTO`, and `ERR_BAD_RESPONSE` codes plus case-insensitive `sslv3_alert_close_notify` / `ssl alert number 0` / `close_notify` checks on `error` and `error.cause` in `isTransientNetworkError`.
- **Group Post Target Normalization:** Updated `publishGroupPost` to accept numeric IDs, vanity slugs, and group URLs via `normalizeGroupIdentifier` while rejecting empty or malformed identifiers with `MetaGraphError('validation')`.

### Migration Guide (`v0.2.0` -> `v0.3.0`)

| Removed in `v0.3.0` | Replacement |
| --- | --- |
| `client.domains.<domain>.<method>(...)` | Use top-level OOP APIs `client.<api>.<method>(...)` (for example `client.account.scanProfileHeader(...)`, `client.post.postToPersonal(...)`, `client.upload.uploadImage(...)`, `client.livestream.createLivestream(...)`) **or** call standalone functions directly: `account.getProfileHeader(client.domainContext, ...)` |
| `createDomains(ctx)` / `DomainModules` | `createApiModules(ctx)` (`ApiModules`) or pass `ctx: DomainContext` directly to standalone domain functions |
| `create*Domain(ctx)` / `*Domain` (e.g. `createPostsDomain`, `PostsDomain`) | Instantiate the corresponding `*Api` class (`new PostApi(ctx)`) or import standalone functions from `'metagraph'` (e.g. `posts.publishPersonalPost(ctx, input)`) |
| `client.domains` property on `MetaGraph` / `MetaGraphClient` | `client.domainContext` (`DomainContext`) |
| `new MetaGraph({ ..., domains })` | `new MetaGraph({ ..., domainContext })` |

## [0.2.0] - 2026-12-07

### Added
- **12 Web Domain Modules (`client.domains`):** Implemented `auth`, `account`, `media`, `posts`, `comments`, `interactions`, `groups`, `pages`, `friends`, `business`, `recovery`, and `livestream` over shared `_shared` seams (`context`, `pagination`, `feedback`, `text`) with `232` web operations across `13` manifests in `registry/web/`.
- **Headless Mobile Subpath (`metagraph/mobile`):** Added `createMobileClient`, `MobileHttpClient` with ranked stop-latch protection (`auth` < `http_refusal` < `rate_limit`) and first-party OAuth origin gating, `DEFAULT_MOBILE_PROFILE`, lazy `loadDeviceCatalog`, pure `node:crypto` RSA+AES password encryption (`encryptMobilePasswordV1`/`V2`), screen payload parser, and TOCTOU-verified photo/video uploads (`9` operations in `registry/mobile/operations.json`, `registry/mobile/device-profiles.json`).
- **E2EE Messaging Subpath (`metagraph/e2ee`):** Added `createE2EEChannel` / `E2EEChannel`, `DEFAULT_E2EE_PROFILE`, lazy `loadTokenDictionary`, `BinaryDecoder` / `BinaryEncoder` with prototype-pollution and recursion-depth guards, pure-Node `Noise_XX_25519_AESGCM_SHA256` transport (`NoiseHandshake`, `NoiseCipher`), Encrypt-then-MAC `encryptE2EEMedia` / `decryptE2EEMedia`, atomic `0o600` `DeviceKeyStore`, bounded `RetryJournal`, and lazy optional runtime loading for `ws` and `libsignal`.
- **Optional RTMP Streaming (`client.domains.livestream`):** Added lazy runtime peer loading for `fluent-ffmpeg` and `ffmpeg-static` with automatic stream-key redaction (`redactRtmpUrl`), graceful `'q\n'` stop + `SIGKILL` grace fallback, and abort-linked session monitoring.
- **Documentation & CI Coverage:** Added [Web Domains](docs/domains.md) and [Mobile & E2EE](docs/mobile-and-e2ee.md), expanded `docs/api-reference.md`, `docs/wire-profile.md`, `docs/architecture.md`, and `SECURITY.md`, and added ESM/CJS smoke verification for `.`, `./mobile`, and `./e2ee` in `.github/workflows/ci.yml`.

### Fixed
- **Strict TypeScript Declaration Check:** Replaced `export type *` wildcard type re-exports so generated `dist/*.d.ts` files pass consumer typechecking even with `skipLibCheck: false`.

## [0.1.0] - 2026-12-07

### Added
- **Core Protocol Layer:** Overridable `WireProfile` defaults (`*.example.invalid`), 12-category `MetaGraphError` taxonomy with pre-execution schema drift classification, concatenated/NDJSON brace-stack JSON scanner with raw control-character escaping, and unified `parseWireResponse` supporting Relay `@defer`/`@stream` frame merging, numeric legacy error envelopes, and prototype-pollution path guards.
- **Session Layer:** Deterministic `CookieJar`, safe bounded-regex `TokenExtractor`, and actor-safe `SessionStore` with `expectedActorId` validation, strict opt-in anonymous isolation, single-flight token refresh with epoch guard, per-caller `AbortSignal` isolation, and browser cold-start cookie bootstrap support.
- **3-Layer Operation Registry:** Declarative manifest schema (`schemaVersion: 1`), shared flag presets, strict validator, immutable `PayloadBuilder`, local & remote override sync (`If-None-Match` ETag + TTL + atomic disk cache with graceful offline fallback), and serialized Windows-safe override persistence.
- **Unified Transport Seam & Executor:** `HttpTransport` (HTTP/HTTPS/SOCKS proxy agents, strict TLS by default, optional gzip request bodies, jittered transient retry for queries only), `BrowserTransport` (parameterized non-obfuscated XHR & Relay network dispatch scripts), single-flight `LiveDiscovery` self-healing engine, `GraphExecutor`, and `createMetaGraph` factory.
- **Built-in CLI (`metagraph`):** Zero-dependency `harvest` (HAR capture with automatic secret redaction + JS bundle scanner), `diff` (with `flagPresets` resolution and `--json` mode), and `validate` commands.
- **Core Utilities:** Runtime type guards, abortable jittered retry, keyed `SingleFlight`, shared `raceWithAbort`, RFC 6238 TOTP generator, and lightweight media MIME lookup table.
- **Packaging, CI/Release & Documentation:** Dual ESM + CJS build (`tsup`) with separate `.d.ts` / `.d.cts` conditional exports, standalone example `registry/`, GitHub Actions CI & Release workflows (tarball + `SHA256SUMS.txt`), and structured documentation suite (`README.md`, `docs/README.md`, getting started, wire profile, registry & discovery, transports & sessions, error handling, API reference, CLI reference, and architecture).

[Unreleased]: https://github.com/Thanhh2615/metagraph/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/Thanhh2615/metagraph/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/Thanhh2615/metagraph/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Thanhh2615/metagraph/releases/tag/v0.1.0
