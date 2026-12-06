# Operation Registry, Remote Sync & Live Discovery

Persisted GraphQL APIs rotate `docId`s, rename feature flags, and change argument lists independently of client releases. MetaGraph keeps all volatile request metadata outside application logic using three complementary layers.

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

### Shared Presets (`registry/presets/relay-flags.json`)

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

### Domain Manifest (`registry/web/feed.json`)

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

### Partial Override Document (`ops-override.json`)

Overrides only need to specify changed fields:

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

## 2. Variable Merge Order (`PayloadBuilder`)

For each execution, `buildOperationVariables` builds a fresh object without mutating inputs:

1. Each preset listed in `spec.flagPresets` (in declared order)
2. `spec.flagOverrides`
3. `spec.defaults`
4. Caller-supplied `variables` (skipping `undefined` values and forbidden keys)
5. Runtime-discovered `liveProvidedVariables` matching `profile.relayFlagPrefix`
6. Optional `stripUnknownArguments`: when enabled alongside `spec.argumentNames`, removes stale non-relay keys rejected by upstream schema drift.

## 3. Remote Override Sync (ETag + TTL)

Configure `registry.remote` to pull updates from any static host, CDN, or object store:

- Sends `If-None-Match` with the previously cached ETag.
- On `304 Not Modified`, preserves the existing override and refreshes TTL.
- On `200 OK`, validates the JSON schema **before** mutating memory or touching `cacheFile`, writes atomically (`tmp` + `rename`), and clears `remoteEtag` if the response omitted an `ETag` header.
- Restores `fetchedAt` from `cacheFile` on restart so restarts continue honoring `ttlMs`.
- On HTTP errors, invalid JSON, schema failures, network outages, or read-only filesystems, logs a warning through `logger.warn` and falls back gracefully without crashing startup.

## 4. Live Self-Healing (`LiveDiscovery`)

When `registry.autoDiscover` is `true` and a `PageDriver` is supplied:

1. `GraphExecutor` triggers `LiveDiscovery` **only** when the response reports `stale_operation` or `schema_drift` with `preExecution: true` (zero non-null `data`).
2. `LiveDiscovery` deduplicates concurrent probes per `operationKey` via `SingleFlight` and inspects `<moduleHint>` (or `<friendlyName>$Parameters` for queries) via the page module loader, loading `entrypointHints` with guaranteed handle cleanup inside `finally`.
3. `GraphExecutor` compares the discovered patch against the **latest** resolved spec (including `flagPresets`) so concurrent callers only record and persist the delta once.
4. `persistOverrideFile` writes are serialized through an internal promise queue to avoid rename contention on Windows NTFS; disk write failures warn without failing the already-healed request.
5. `onOperationUpdated` fires on `patch`, `discovery`, and `fallback_promoted` events so host applications can forward updated definitions back to a shared manifest store.

## 5. Offline CLI Workflow (`metagraph`)

- `metagraph harvest --har <file> [--base <dir>] --out <file>` -- Channel-aware HAR extractor (`web`, `business`, `mobile`) rejecting unsafe integers (`> Number.MAX_SAFE_INTEGER`) and automatically redacting cookies, tokens, and arbitrary variable values.
- `metagraph harvest --bundle <dir> [--base <dir>] --out <file>` -- Bounded, quote-aware scanner for persisted request blocks inside `.js`/`.mjs`/`.cjs` chunks.
- `metagraph diff --base <dir> --candidate <file> [--json]` -- Reports changed `docId`s, effective flag diffs (with `flagPresets` resolved), added/removed arguments, and unmapped operations.
- `metagraph validate <dir>` -- Validates `schemaVersion`, numeric `docId`/`clientDocId`, duplicate keys, preset references, and cross-key `friendlyName` collisions.
