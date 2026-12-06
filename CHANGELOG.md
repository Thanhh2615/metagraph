# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-07

### Added
- **Core Protocol Layer:** Overridable `WireProfile` defaults, 12-category `MetaGraphError` taxonomy with pre-execution schema drift classification, concatenated/NDJSON brace-stack JSON scanner with raw control-character escaping, and unified `parseWireResponse` supporting Relay `@defer`/`@stream` frame merging, numeric legacy error envelopes, and prototype-pollution path guards.
- **Session Layer:** Deterministic `CookieJar`, safe bounded-regex `TokenExtractor`, and actor-safe `SessionStore` with `expectedActorId` validation, strict opt-in anonymous isolation, single-flight token refresh with epoch guard, per-caller `AbortSignal` isolation, and browser cold-start cookie bootstrap support.
- **3-Layer Operation Registry:** Declarative manifest schema (`schemaVersion: 1`), shared flag presets, strict validator, immutable `PayloadBuilder`, local & remote override sync (`If-None-Match` ETag + TTL + atomic disk cache with graceful offline fallback), and serialized Windows-safe override persistence.
- **Unified Transport Seam & Executor:** `HttpTransport` (HTTP/HTTPS/SOCKS proxy agents, strict TLS by default, optional gzip request bodies, jittered transient retry for queries only), `BrowserTransport` (parameterized non-obfuscated XHR & Relay network dispatch scripts), single-flight `LiveDiscovery` self-healing engine, `GraphExecutor`, and `createMetaGraph` factory.
- **Built-in CLI (`metagraph`):** Zero-dependency `harvest` (HAR capture with automatic secret redaction + JS bundle scanner), `diff` (with `flagPresets` resolution and `--json` mode), and `validate` commands.
- **Core Utilities:** Runtime type guards, abortable jittered retry, keyed `SingleFlight`, shared `raceWithAbort`, RFC 6238 TOTP generator, and lightweight media MIME lookup table.
- **Packaging & Documentation:** Dual ESM + CJS build (`tsup`) with separate `.d.ts` / `.d.cts` conditional exports, standalone example `registry/`, architecture and registry guides under `docs/`, and unit/contract test suite (`vitest`).
