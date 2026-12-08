# Getting Started

This guide walks through installing MetaGraph, configuring a `WireProfile`, creating an operation registry, executing typed calls, and testing offline without touching a live network.

---

## 1. Install

Requires **Node.js `>= 20.0.0`**.

```bash
pnpm add https://github.com/Thanhh2615/metagraph/releases/download/v0.3.0/metagraph-0.3.0.tgz
```

To verify tarball integrity before installing, download `metagraph-0.3.0.tgz` and `SHA256SUMS.txt` from the release page:

```bash
sha256sum -c SHA256SUMS.txt
```

---

## 2. Create a Registry Directory

Create a manifest directory outside the package so operation updates stay decoupled from application releases:

```text
my-registry/
├── presets/
│   └── relay-flags.json
└── web/
    ├── index.json
    └── feed.json
```

**`my-registry/presets/relay-flags.json`**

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

**`my-registry/web/index.json`**

```json
{
  "schemaVersion": 1,
  "revision": "1.0.0",
  "files": ["feed.json"]
}
```

**`my-registry/web/feed.json`**

```json
{
  "schemaVersion": 1,
  "revision": "1.0.0",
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

Validate the directory with the bundled CLI:

```bash
pnpm exec metagraph validate ./my-registry
# Validated ./my-registry: 1 operations, 0 error(s), 0 warning(s)
```

---

## 3. Minimal Setup

`DEFAULT_WIRE_PROFILE` uses neutral placeholder domains (`*.example.invalid`). Override at least `origins` and any protocol-specific keys required by your target host (see [Wire Profile](wire-profile.md)):

```ts
import { createMetaGraph, type WireProfileOverride } from 'metagraph';

const wireProfile: WireProfileOverride = {
  origins: {
    web: 'https://your-host.example',
    business: 'https://business.your-host.example',
  },
  headers: {
    friendlyName: 'x-graph-friendly-name',
  },
  formKeys: {
    friendlyName: 'req_friendly_name',
    csrfToken: 'csrf_token',
  },
};

const cookies = process.env.SESSION_COOKIES ?? '';

const client = await createMetaGraph({
  wireProfile,
  session: {
    ...(cookies.length > 0 ? { cookies } : {}),
    tokenTtlMs: 300_000,
  },
  registry: {
    bundledDir: './my-registry',
  },
});

interface FeedConnection {
  readonly edges: readonly { readonly node: { readonly id: string } }[];
  readonly page_info?: { readonly end_cursor?: string; readonly has_next_page?: boolean };
}

const result = await client.execute<FeedConnection>('feed.listItems', { count: 20 });
console.log(result.data.edges.length, result.transport, result.healed);
```

> [!NOTE]
> The conditional spread `...(cookies.length > 0 ? { cookies } : {})` satisfies strict TypeScript with `exactOptionalPropertyTypes: true`.
>
> Looking for typed domain workflows instead of raw `client.execute(...)`? Call any of the 16 top-level OOP API modules on `client` (`auth`, `account`, `setting`, `upload`, `post`, `comment`, `reaction`, `share`, `story`, `group`, `page`, `friend`, `business`, `recovery`, `livestream`, `utils`) or invoke standalone functions from the 12 domain namespaces with `client.domainContext` — see [Web Domains](domains.md) and [Mobile & E2EE](mobile-and-e2ee.md).

---

## 4. Production Setup (Remote Sync, Proxy & Self-Healing)

Combine remote ETag manifest syncing, local override persistence, an authenticated proxy, a structured logger, and `PageDriver` for browser fallback + `LiveDiscovery`:

```ts
import { createMetaGraph, type Logger, type PageDriver } from 'metagraph';

declare const pageDriver: PageDriver;
declare const logger: Logger;

const client = await createMetaGraph({
  wireProfile: {
    origins: { web: 'https://your-host.example' },
  },
  mode: 'auto',
  timeoutMs: 30_000,
  maxRetries: 2,
  proxy: {
    url: 'socks5://proxy.internal:1080',
    username: 'worker-01',
    password: 'replace-with-secret',
    insecureTls: false,
    forceIpv4: true,
  },
  drivers: {
    page: pageDriver,
    logger,
  },
  registry: {
    bundledDir: './my-registry',
    overrideFile: './state/ops-override.json',
    persistOverrideFile: './state/ops-override.json',
    remote: {
      url: 'https://cdn.example/metagraph/overrides.json',
      cacheFile: './state/remote-cache.json',
      ttlMs: 3_600_000,
    },
    syncOnInit: true,
    autoDiscover: true,
    discoveryTimeoutMs: 10_000,
    onOperationUpdated: (event) => {
      logger.info('Operation updated', {
        key: event.operationKey,
        reason: event.reason,
        nextDocId: event.nextDocId,
      });
    },
  },
});

console.log(client.registry.listKeys().length);
```

When `drivers.page` is supplied, `session.cookies` is optional — `SessionStore` automatically harvests live cookies and tokens on first use.

---

## 5. Offline Testing with Fake Adapters

All core classes accept injected seams so domain code can be unit-tested with zero network I/O:

```ts
import {
  GraphExecutor,
  OperationRegistry,
  SessionStore,
  type TransportAdapter,
} from 'metagraph';

const registry = await OperationRegistry.create({
  bundled: {
    presets: {},
    operations: {
      'feed.listItems': {
        friendlyName: 'FeedTimelinePaginationQuery',
        kind: 'query',
        docId: '1000000000000010',
        responsePaths: ['data.node.feed'],
      },
    },
  },
});

const session = new SessionStore({
  cookies: 'session_uid=42; session_secret=test',
  fetcher: async () => ({
    tokens: { csrfToken: 'csrf-token', lsdToken: 'lsd-token' },
  }),
});

const fakeTransport: TransportAdapter = {
  name: 'http',
  send: async () => ({
    status: 200,
    body: JSON.stringify({ data: { node: { feed: { items: ['a', 'b'] } } } }),
  }),
};

const executor = new GraphExecutor({ registry, session, httpTransport: fakeTransport });
const res = await executor.execute<{ readonly items: readonly string[] }>('feed.listItems');
console.log(res.data.items); // ['a', 'b']
```

---

[Prev: Docs Home](README.md) &middot; [Next: Wire Profile](wire-profile.md)
