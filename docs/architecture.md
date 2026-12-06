# Architecture & Safety Invariants

MetaGraph is structured around **deep modules** hidden behind **four explicit seams**. Each seam encapsulates a real axis of variation so callers and tests interact with a small, stable surface.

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
        Exec-->>Caller: ExecutionResult<T>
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

## Error Taxonomy (`MetaGraphError`)

Every failure is normalized into `MetaGraphError` with typed `category`, optional `code`/`subcode`/`httpStatus`/`traceId`/`operationKey`, `retryable`, and `preExecution` flags:

| Category | Typical Trigger | `preExecution` | Retry / Recovery |
| --- | --- | --- | --- |
| `stale_operation` | `No query with id`, `PersistedQueryNotFound`, empty `{ payload: {} }` | `true` (when zero non-null data) | Try up to 2 `fallbackDocIds`, then 1 `LiveDiscovery` cycle |
| `schema_drift` | `Unknown argument`, `Cannot query field`, `missing_required_variable_value` | `true` (when zero non-null data) | 1 `LiveDiscovery` cycle + `stripUnknownArguments` |
| `auth` | HTTP `401`, codes `102/190/463/467/1357001/1357004`, `OAuthException` | `false` | 1 single-flight session refresh + retry |
| `checkpoint` | Checkpoint URL redirect, challenge form, code `2136001` | `false` | Fails loudly; caller runs recovery flow |
| `rate_limit` | HTTP `429`, codes `368/1675004/3252001` | `false` | Fails loudly for caller backoff |
| `invalid_cursor` | Code `1675011` | `false` | Fails loudly so caller resets pagination |
| `permission` | HTTP `403` (without checkpoint markers) or access-denied error | `false` | Non-retryable |
| `network` | Socket/DNS/timeout codes or HTTP `502/503/504` | `false` | Auto-retried ONLY for `kind: 'query'` |
| `parse` | Malformed/unclosed JSON, unexpected HTML, forbidden incremental path | `false` | Non-retryable |
| `validation` | Missing operation key, `expectedActorId` mismatch, invalid manifest | `false` | Fails before dispatch |
| `aborted` | Caller `AbortSignal` triggered | `false` | Immediate isolated rejection |
| `upstream` | Unclassified non-zero upstream error | `false` | Non-retryable |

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
├── domains/                 # Domain module namespace (extensible)
└── cli/                     # Zero-dep harvest, diff, validate CLI
```
