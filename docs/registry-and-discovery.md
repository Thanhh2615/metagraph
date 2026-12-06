# Operation Registry, Remote Sync & Live Discovery

Persisted GraphQL APIs rotate `docId`s, toggle Relay feature flags, and evolve argument lists independently of application releases. MetaGraph keeps all volatile request metadata outside source code across three layers:

```text
runtime (LiveDiscovery / patch())  >  override (local JSON / remote ETag cache)  >  bundled
```

---

## 1. Directory Layout & Schemas (`schemaVersion: 1`)

```text
registry/
├── presets/
│   └── relay-flags.json      # Shared provider flags reused across operations
├── web/
│   ├── index.json            # Ordered list of domain manifest files
│   ├── account.json
│   └── feed.json
└── mobile/
    └── operations.json       # Optional mobile operations (docId or clientDocId)
```

### Shared Presets (`presets/relay-flags.json`)

```json
{
  "schemaVersion": 1,
  "presets": {
    "relay.core": {
      "__relay_internal__pv__EnableIncrementalFeedrelayprovider": true,
      "__relay_internal__pv__IsCompactLayoutrelayprovider": false
    }
  }
}
```

### Domain Manifest (`web/feed.json`)

```json
{
  "schemaVersion": 1,
  "revision": "0.1.0",
  "domain": "feed",
  "operations": {
    "feed.listItems": {
      "friendlyName": "FeedTimelinePaginationQuery",
      "kind": "query",
      "docId": "1000000000000010",
      "fallbackDocIds": ["1000000000000011"],
      "moduleHint": "FeedTimelinePaginationQuery.graphql",
      "channel": "web",
      "transport": "any",
      "flagPresets": ["relay.core"],
      "defaults": { "count": 10 },
      "responsePaths": ["data.node.feed", "data.node_v2.feed"]
    }
  }
}
```

### `OperationSpec` Fields

| Field | Type | Required | Default | Description |
| --- | --- | --- | --- | --- |
| `friendlyName` | `string` | Yes | — | Upstream GraphQL operation name |
| `kind` | `'query' \| 'mutation'` | Yes | — | Controls query-only HTTP retries and discovery hints |
| `docId` | `string` (digits only) | Yes* | — | Persisted numeric document ID (*either `docId` or `clientDocId` is required) |
| `clientDocId` | `string` (digits only) | No* | — | Client-side persisted document ID (common on `mobile`) |
| `fallbackDocIds` | `readonly string[]` | No | `undefined` | Ordered backup numeric IDs tried (max 2) on pre-execution `stale_operation` |
| `moduleHint` | `string` | No | `undefined` | Browser module identifier inspected by `LiveDiscovery` |
| `entrypointHints` | `readonly string[]` | No | `undefined` | Optional Bootloader modules loaded before probing `moduleHint` |
| `channel` | `'web' \| 'business' \| 'mobile'` | No | `'web'` | Selects origin, session channel, and default caller class |
| `transport` | `'any' \| 'http' \| 'browser'` | No | `'any'` | Transport restriction enforced by `GraphExecutor` |
| `browserStrategy` | `'xhr' \| 'relay'` | No | `'xhr'` | Dispatch strategy when running inside `BrowserTransport` |
| `flagPresets` | `readonly string[]` | No | `undefined` | Preset group names from `presets/relay-flags.json` |
| `flagOverrides` | `Record<string, FlagValue>` | No | `undefined` | Per-operation scalar flag overrides (`boolean \| number \| string \| null`) |
| `defaults` | `Record<string, unknown>` | No | `undefined` | Default variable values merged before caller `variables` |
| `responsePaths` | `readonly string[]` | No | `undefined` | Dot-notation paths tried in order to extract `ExecutionResult.data` |
| `argumentNames` | `readonly string[]` | No | `undefined` | Allowed top-level non-relay argument names used when `stripUnknownArguments` is enabled |
| `callerClass` | `string` | No | from `WireProfile` | Overrides `profile.callerClasses[channel]` |
| `analyticsTags` | `readonly string[]` | No | `undefined` | Optional analytics tags appended to form payload |
| `notes` | `string` | No | `undefined` | Free-form maintainer note |

### Partial Override Document (`ops-override.json`)

Override files only need to declare changed fields:

```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-12-07T00:00:00.000Z",
  "operations": {
    "feed.listItems": {
      "docId": "1000000000000099",
      "flagOverrides": {
        "__relay_internal__pv__IsCompactLayoutrelayprovider": true
      }
    }
  }
}
```

---

## 2. Variable Merge Order (`PayloadBuilder`)

For every request, `buildOperationVariables` creates a fresh object without mutating any input:

1. Each preset listed in `spec.flagPresets` (in declared order)
2. `spec.flagOverrides`
3. `spec.defaults`
4. Caller-supplied `variables` (skipping `undefined` values and forbidden prototype keys)
5. Runtime-discovered `liveProvidedVariables` matching `profile.relayFlagPrefix`
6. Optional `stripUnknownArguments`: when enabled alongside `spec.argumentNames`, removes stale non-relay keys rejected by upstream schema drift.

---

## 3. Remote Override Sync (ETag + TTL)

Configure `registry.remote` to pull patch documents from any static host, CDN, or object store:

```ts
import { OperationRegistry } from 'metagraph';

const registry = await OperationRegistry.create({
  bundledDir: './my-registry',
  remote: {
    url: 'https://cdn.example/metagraph/overrides.json',
    cacheFile: './.cache/overrides.json',
    ttlMs: 3_600_000, // 1 hour (default)
    timeoutMs: 10_000,
    headers: { Authorization: 'Bearer <read-only-token>' },
  },
});

const status = await registry.syncRemote();
// 'updated' | 'not_modified' | 'skipped' | 'fallback'
```

- Sends `If-None-Match` using the last cached ETag.
- On `304 Not Modified`, preserves the active override and refreshes `fetchedAt`.
- On `200 OK`, validates the JSON schema **before** mutating memory or `cacheFile`, writes atomically (`tmp -> rename`), and clears `remoteEtag` if the response omits `ETag`.
- Restores `fetchedAt` from `cacheFile` on startup so process restarts continue honoring `ttlMs`.
- On HTTP errors, invalid JSON, schema failures, network outages, or read-only filesystems, logs a warning via `logger.warn` and returns `'fallback'` without crashing.
- Pass `remote.fetcher` (`RemoteFetchAdapter`) to plug in a custom HTTP client or mock in tests.

---

## 4. Live Self-Healing (`LiveDiscovery`)

When `registry.autoDiscover: true` and `drivers.page` are provided:

1. `GraphExecutor` invokes `LiveDiscovery` **only** when the response reports `stale_operation` or `schema_drift` with `preExecution: true` (zero non-null `data`).
2. `LiveDiscovery` deduplicates concurrent probes per `operationKey` via `SingleFlight` and inspects `moduleHint` (or `<friendlyName>$Parameters` for queries) through the browser module loader, cleaning up loaded `entrypointHints` handles inside `finally`.
3. `GraphExecutor` compares the discovered patch against the **latest** resolved spec (including `flagPresets`) so concurrent callers only record and persist actual deltas once.
4. `persistOverrideFile` writes are serialized through an internal promise queue to avoid rename contention on Windows NTFS; write errors emit `logger.warn` without failing the healed call.
5. Subscribe to `onOperationUpdated` (`'patch' | 'discovery' | 'fallback_promoted'`) to stream runtime updates to your central registry store:

```ts
const client = await createMetaGraph({
  registry: {
    bundledDir: './my-registry',
    persistOverrideFile: './state/ops-override.json',
    autoDiscover: true,
    onOperationUpdated: (event) => {
      console.log(event.reason, event.operationKey, event.previousDocId, '->', event.nextDocId);
    },
  },
});
```

---

[Prev: Wire Profile](wire-profile.md) &middot; [Next: Transports & Sessions](transport-and-sessions.md)
