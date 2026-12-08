# Architecture & Safety Invariants

MetaGraph is structured around **deep modules** hidden behind **four explicit seams** across its root web SDK (`metagraph`), headless mobile transport (`metagraph/mobile`), and encrypted peer messaging (`metagraph/e2ee`).

---

## The Four Seams

1. **`WireProfile` / `MobileWireProfile` / `E2EEWireProfile`**
   - Centralize all overridable protocol origins, endpoint paths, HTTP header names, client hints, form/registration keys, cookie names, runtime module identifiers, and token regexes.
   - All defaults ship strictly with neutral placeholder values (`*.example.invalid`, `chat.invalid`). Real deployments inject environment-specific overrides at runtime.
2. **`OperationRegistry` (`src/registry/operation-registry.ts`)**
   - Decouples volatile persisted query metadata (`docId`, `clientDocId`, `fallbackDocIds`, shared `flagPresets`, `defaults`, `responsePaths`) across `registry/web/*.json` (`232` web ops) and `registry/mobile/operations.json` (`9` mobile ops) from TypeScript code.
   - Precedence order: `runtime` (live discovery / `patch()`) > `override` (local JSON / remote ETag cache) > `bundled`.
3. **`TransportAdapter` (`src/core/transport/contracts.ts`)**
   - Unified `send(request, context, signal)` interface implemented by `HttpTransport` (Axios + proxy agents + gzip) and `BrowserTransport` (in-page XHR or Relay dispatch via `PageDriver`).
   - `auto` mode sends over HTTP by default and automatically routes `transport: 'browser'` operations to `BrowserTransport`.
4. **`HostDrivers` (`src/core/transport/contracts.ts`)**
   - Pure TypeScript port interfaces (`PageDriver`, `Logger`, `MailInbox`, `PhoneVerifier`, `CaptchaSolver`, `ProxyConfig`) with safe defaults (`NOOP_LOGGER`), avoiding hard coupling to Playwright, Puppeteer, Electron, SMS providers, or captcha vendors.

---

## Request & Self-Healing Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant Caller as Caller / Domain
    participant Exec as GraphExecutor
    participant Reg as OperationRegistry
    participant Sess as SessionStore
    participant Trans as TransportAdapter
    participant Parse as parseWireResponse
    participant Disc as LiveDiscovery

    Caller->>Exec: execute(opKey, vars, opts)
    Exec->>Reg: resolve(opKey)
    Reg-->>Exec: ResolvedOperation
    Exec->>Sess: ensureContext({ channel, expectedActorId, anonymous })
    Sess-->>Exec: SessionContext
    Exec->>Exec: buildOperationVariables(spec, presets, vars)
    Exec->>Trans: send(request, context, signal)
    Trans-->>Exec: RawWireResponse
    Exec->>Parse: parseWireResponse(raw, { profile, operationKey })
    alt Success
        Parse-->>Exec: ParsedWireResponse
        Exec-->>Caller: ExecutionResult
    else auth error & !authRetried
        Exec->>Sess: ensureContext({ forceRefresh: true })
        Exec->>Trans: retry send once
    else preExecution stale_operation / schema_drift & !healRetried
        Exec->>Disc: discover(opKey, spec, signal)
        Disc-->>Reg: recordDiscovery (only if diff vs latest spec)
        Exec->>Trans: retry send once (stripUnknownArguments: true)
    else Unrecoverable / cap reached
        Exec-->>Caller: throw MetaGraphError
    end
```

---

## Core Safety Invariants

- **Strict TLS by default:** Direct and proxied HTTPS agents require valid certificates unless `proxy.insecureTls: true` is explicitly passed.
- **No mutation replay:** Transient network retries only apply to `kind: 'query'`. Self-healing only runs when `preExecution === true` (zero non-null `data`).
- **Actor consistency:** `SessionStore` guards `expectedActorId` both before and after shared `SingleFlight` refreshes and discards stale write-backs using a monotonic `cacheEpoch`.
- **Zero silent anonymous downgrade:** Missing cookies throw `auth`; anonymous web calls require explicit `{ anonymous: true }` and send empty `Cookie` headers with `withCredentials = false`.
- **Subpath isolation & lazy peers:** `metagraph/mobile` gates `Authorization: OAuth` strictly to first-party origins and enforces ranked stop latches; `metagraph/e2ee` verifies Encrypt-then-MAC HMAC tags before decryption and persists keys at `0o600`; optional peers (`ws`, `libsignal`, `fluent-ffmpeg`, `ffmpeg-static`) load lazily at runtime with zero static bundle coupling.
- **Prototype-pollution defense:** Incremental `@defer` / `@stream` patches, manifest validators, payload builders, header mergers, and HAR harvesters skip or reject `__proto__`, `constructor`, and `prototype`. Sparse array indices are capped at `100_000`.
- **Bounded file complexity:** Files under `src/` target `~500` LOC with a hard ceiling of `<= 550` LOC (verified in `test/core/package-hygiene.test.ts`), ESLint `max-depth: 4`, zero `any`, zero `!`, and zero `console.log`.

For the full 12-category error table and recovery examples, see [Error Handling](error-handling.md).

---

## Directory Layout

```text
src/
├── index.ts                 # Explicit root barrel exporting MetaGraph, *Api classes, core & domains
├── client.ts                # MetaGraph class, MetaGraphClient, createMetaGraph bootstrap
├── api/                     # 16 top-level *Api OOP facades bound directly to DomainContext
├── core/
│   ├── protocol/            # wire-profile, default-patterns, errors, json-scanner, response-parser
│   ├── session/             # cookie-jar, token-extractor, session-store
│   ├── transport/           # contracts, proxy-agent, http/browser transports, executor
│   └── utils/               # guard, retry, abort, single-flight, totp, mime
├── registry/                # types, validator, manifest-loader, payload-builder, registry, live-discovery
├── domains/
│   ├── _shared/             # context, pagination, feedback, text seams
│   ├── auth/                # cookies, credential FSM, local TOTP, batch UID check
│   ├── account/             # profile sections, security/2FA rotation, switchActor, scans
│   ├── media/               # symlink/size file guard, photo & 3-step video uploads
│   ├── posts/               # personal/group/business/story/marketplace/reel publishing & feeds
│   ├── comments/            # paginated comments, threaded replies, livestream pinning
│   ├── interactions/        # reactions, wall/group/story reshares, story replies
│   ├── groups/              # discovery, join/questions, feeds, moderation & roles
│   ├── pages/               # listings, ads search, settings, name change, admin roles
│   ├── friends/             # friend search, requests, suggestions, birthday wishes
│   ├── business/            # BusinessTokenStore, BusinessGraphClient, assets, account quality
│   ├── recovery/            # flow detector, identity lock FSM, verification upload FSM
│   └── livestream/          # broadcast CRUD, heartbeats, lazy FFmpeg RTMP streamer
├── mobile/                  # Headless mobile client, password-crypto, screen-parser, upload
├── e2ee/                    # Noise XX socket, Signal store, binary XML codec, protobuf, media-crypto
└── cli/                     # Zero-dep harvest, diff, validate CLI

registry/
├── presets/relay-flags.json
├── web/                     # index.json + 13 web domain manifests (232 ops)
└── mobile/                  # operations.json (9 ops) + device-profiles.json (5 synthetic devices)
```

---

[Prev: CLI Reference](cli-reference.md) &middot; [Back to Docs Home](README.md)
