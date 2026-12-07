# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- **Top-Level OOP Facade (`MetaGraph` & `*Api` Modules):** Added the `MetaGraph` client class (`MetaGraph.create(options?)`) and `createApiModules(domains)` exposing 16 familiar top-level API classes directly on `client` (`auth`, `account`, `setting`, `upload`, `post`, `comment`, `reaction`, `share`, `story`, `group`, `page`, `friend`, `business`, `recovery`, `livestream`, `utils`) while preserving `createMetaGraph(options?)` and `client.domains.*` for backwards compatibility.

### Changed
- **Client Contract (`MetaGraphClient`):** Extended `MetaGraphClient` with `ApiModules` (adding the 16 required `*Api` properties for direct interface implementers or manual mocks; `createMetaGraph()` callers remain backwards-compatible).
- **License:** Changed project license from `MIT` to `AGPL-3.0-only` ([LICENSE](LICENSE)) with dual commercial licensing option via maintainer contact; prior tagged releases (`v0.1.0`, `v0.2.0`) remain licensed under `MIT`.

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

[Unreleased]: https://github.com/Thanhh2615/metagraph/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/Thanhh2615/metagraph/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/Thanhh2615/metagraph/releases/tag/v0.1.0
