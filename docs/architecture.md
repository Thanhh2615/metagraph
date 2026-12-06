# Architecture & Safety Invariants

MetaGraph is structured around **deep modules** hidden behind **four explicit seams**. Each seam encapsulates a real axis of variation so callers and tests interact with a small, stable surface.

---

## The Four Seams

1. **`WireProfile` (`src/core/protocol/wire-profile.ts`)**
   - Centralizes all overridable protocol origins, endpoint paths, HTTP header names, client hints, form keys, cookie names, error trace keys, runtime module identifiers, and HTML token extraction regexes.
   - `DEFAULT_WIRE_PROFILE` ships with neutral placeholder defaults (`*.example.invalid`). Real deployments inject an environment-specific profile via `createMetaGraph({ wireProfile })`.
2. **`OperationRegistry` (`src/registry/operation-registry.ts`)**
   - Decouples volatile persisted query metadata (`docId`, `clientDocId`, `fallbackDocIds`, shared `flagPresets`, `defaults`, `responsePaths`) from TypeScript application code.
   - Precedence order: `runtime` (live discovery / `patch()`) > `override` (local JSON / remote ETag cache) > `bundled`.
3. **`TransportAdapter` (`src/core/transport/contracts.ts`)**
   - Unified `send(request, context, signal)` interface implemented by:
     - `HttpTransport` (pure Node.js HTTP via Axios + proxy agents + optional gzip body)
     - `BrowserTransport` (in-page XHR or Relay network dispatch via injected `PageDriver`)
   - `auto` mode sends over HTTP by default and automatically routes `transport: 'browser'` operations to `BrowserTransport`.
4. **`HostDrivers` (`src/core/transport/contracts.ts`)**
   - Pure TypeScript interfaces (`PageDriver`, `Logger`, `MailInbox`, `ProxyConfig`) with safe defaults (`NOOP_LOGGER`), avoiding hard coupling to Playwright, Puppeteer, Electron, or external logging frameworks.

---

## Request & Self-Healing Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant Caller as Caller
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
- **Zero silent anonymous downgrade:** Missing cookies throw `auth`; anonymous calls require explicit `{ anonymous: true }` and send empty `Cookie` headers with `withCredentials = false`.
- **Prototype-pollution defense:** Incremental `@defer` / `@stream` patches, manifest validators, payload builders, header mergers, and HAR harvesters skip or reject `__proto__`, `constructor`, and `prototype`. Sparse array indices are capped at `100_000`.
- **Bounded file complexity:** Every file under `src/` stays strictly `<= 350` LOC (verified in `test/core/package-hygiene.test.ts`), with zero `any`, zero `!`, and zero `console.log` in core/registry modules.

For the full 12-category error table and recovery examples, see [Error Handling](error-handling.md).

---

## Directory Layout

```text
src/
├── index.ts                 # Public createMetaGraph factory & re-exports
├── core/
│   ├── protocol/            # wire-profile, errors, json-scanner, response-parser
│   ├── session/             # cookie-jar, token-extractor, session-store
│   ├── transport/           # contracts, proxy-agent, http/browser transports, executor
│   └── utils/               # guard, retry, abort, single-flight, totp, mime
├── registry/                # types, validator, manifest-loader, payload-builder, registry, live-discovery
├── domains/                 # Extensible domain module namespace
└── cli/                     # Zero-dep harvest, diff, validate CLI
```

---

[Prev: CLI Reference](cli-reference.md) &middot; [Back to Docs Home](README.md)
