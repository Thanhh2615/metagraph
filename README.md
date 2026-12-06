<h1 align="center">MetaGraph</h1>

<p align="center">
  <strong>A modular TypeScript SDK for persisted GraphQL/Relay operations, actor-safe sessions, and live self-healing registries.</strong>
</p>

<p align="center">
  <a href="https://github.com/Thanhh2615/metagraph/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Thanhh2615/metagraph/ci.yml?branch=main&style=flat-square&label=CI&labelColor=141414&color=22c55e" alt="CI Status" /></a>
  <a href="https://github.com/Thanhh2615/metagraph/releases/latest"><img src="https://img.shields.io/github/v/release/Thanhh2615/metagraph?style=flat-square&label=Release&labelColor=141414&color=38bdf8" alt="Latest Release" /></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/Node-%3E%3D20.0.0-4ade80?style=flat-square&labelColor=141414" alt="Node >= 20.0.0" /></a>
  <a href="docs/api-reference.md"><img src="https://img.shields.io/badge/TypeScript-Strict-3178c6?style=flat-square&labelColor=141414" alt="Strict TypeScript" /></a>
  <a href="#package-exports"><img src="https://img.shields.io/badge/Module-ESM%20%2B%20CJS-a78bfa?style=flat-square&labelColor=141414" alt="ESM and CJS" /></a>
  <a href="#package-exports"><img src="https://img.shields.io/badge/Deps-4%20Core-38bdf8?style=flat-square&labelColor=141414" alt="4 Core Dependencies" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-e6e6e6?style=flat-square&labelColor=141414" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#installation">Installation</a> &middot;
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="docs/README.md">Docs</a> &middot;
  <a href="docs/api-reference.md">API Reference</a> &middot;
  <a href="docs/cli-reference.md">CLI</a> &middot;
  <a href="CHANGELOG.md">Changelog</a>
</p>

---

## Why MetaGraph?

Persisted GraphQL/Relay clients routinely break when upstream services rotate `doc_id` hashes, toggle internal Relay feature flags, change argument lists, or switch between pure HTTP and live browser contexts.

| Problem | MetaGraph Solution |
| --- | --- |
| Hardcoded `doc_id`s scattered across source code | Declarative **3-layer JSON registry** (`runtime > override > bundled`) + shared `flagPresets` |
| Full app rebuilds whenever an upstream hash rotates | **Remote ETag + TTL sync**, **live browser self-healing** (`LiveDiscovery`), and an offline **CLI** (`harvest`, `diff`, `validate`) |
| Separate code paths for Node HTTP vs. browser tabs | Single **`TransportAdapter` seam** (`http` \| `browser` \| `auto`) with a 4-method `PageDriver` |
| Duplicate mutations, leaked cookies, or actor mix-ups | Query-only retries, pre-execution drift checks, `expectedActorId` guards, and isolated `{ anonymous: true }` mode |
| Fragile multi-frame parsers & opaque upstream errors | Unified **NDJSON / `@defer` / `@stream` parser** and a **12-category `MetaGraphError`** taxonomy |

> [!IMPORTANT]
> `DEFAULT_WIRE_PROFILE` and the bundled `registry/` ship with **neutral placeholder defaults** (`*.example.invalid` and 5 sample operations). Inject your own `wireProfile` and external manifest directory at runtime. See [Wire Profile Guide](docs/wire-profile.md).

---

## Key Features

- **Unified Transport Seam:** Execute any operation via Node.js HTTP (`HttpTransport`), an injected browser tab (`BrowserTransport`), or `auto` routing without duplicating domain logic.
- **3-Layer Operation Registry:** Keep `docId`s, `fallbackDocIds`, shared Relay feature flags (`relay.core`), defaults, and `responsePaths` outside source code (`runtime > local/remote override > bundled`).
- **Remote Hot-Patching (ETag + TTL):** Pull override JSON from any HTTP/CDN endpoint with `If-None-Match`, persisted `fetchedAt` TTL across restarts, atomic `tmp -> rename` disk cache, and offline fallback.
- **Live Self-Healing (`LiveDiscovery`):** Probe fresh `docId`, `providedVariables`, and `argumentNames` from the live browser module loader strictly on pre-execution failures (`stale_operation` / `schema_drift`), deduplicated via `SingleFlight` and capped at 1 retry.
- **Unified Wire Response Parser:** Strip anti-hijack prefixes, escape raw JSON control characters, scan NDJSON and concatenated frames, merge `@defer` / `@stream` patches safely (blocking `__proto__` / `constructor` / `prototype`), and surface numeric error envelopes (`1357001` / `1357004`).
- **Actor-Safe Session Store:** Separate account UID from active actor ID, verify `expectedActorId` pre- and post-fetch, isolate `{ anonymous: true }` with zero cookie leakage (no silent downgrade), and isolate per-caller `AbortSignal`s during shared refreshes.
- **Mutation Safety & Strict TLS:** Retry transient network/5xx errors strictly on `kind: 'query'` with jittered backoff; enforce `rejectUnauthorized: true` by default on direct and proxied HTTPS connections.
- **Minimal Footprint & Zero-Dep CLI:** Only **4** runtime dependencies, dual ESM + CJS with separate `.d.ts` / `.d.cts` declarations, strict TypeScript (`0 any`), and a built-in `metagraph` CLI (`harvest`, `diff`, `validate`).

---

## Requirements

- **Node.js** `>= 20.0.0`
- **TypeScript** `>= 5.0` *(optional, full strict types bundled with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`)*

---

## Installation

Install directly from a [GitHub Release](https://github.com/Thanhh2615/metagraph/releases) tarball:

```bash
# pnpm (recommended)
pnpm add https://github.com/Thanhh2615/metagraph/releases/download/v0.1.0/metagraph-0.1.0.tgz

# npm
npm install https://github.com/Thanhh2615/metagraph/releases/download/v0.1.0/metagraph-0.1.0.tgz

# yarn
yarn add https://github.com/Thanhh2615/metagraph/releases/download/v0.1.0/metagraph-0.1.0.tgz
```

Every GitHub Release attaches a `SHA256SUMS.txt` file for tarball verification. To build from source instead:

```bash
git clone https://github.com/Thanhh2615/metagraph.git
cd metagraph
pnpm install && pnpm run build
```

Both ESM (`import { createMetaGraph } from 'metagraph'`) and CommonJS (`const { createMetaGraph } = require('metagraph')`) are supported out of the box.

---

## Quick Start

### 1. Execute a typed operation

```ts
import { createMetaGraph } from 'metagraph';

interface FeedPage {
  readonly edges: readonly { readonly node: { readonly id: string } }[];
}

const client = await createMetaGraph({
  wireProfile: {
    origins: { web: 'https://your-host.example' },
  },
  session: {
    cookies: 'session_uid=10001; session_secret=replace-me',
  },
  registry: {
    bundledDir: './my-registry',
  },
});

const result = await client.execute<FeedPage>('feed.listItems', { count: 20 });
console.log(result.data.edges.length, { healed: result.healed, docId: result.docId });
```

### 2. Handle structured errors

```ts
import { MetaGraphError } from 'metagraph';

try {
  await client.execute('account.updateBio', { bio: 'Hello' }, { expectedActorId: '10001' });
} catch (error: unknown) {
  if (error instanceof MetaGraphError) {
    console.error(error.category, error.code, error.traceId, {
      retryable: error.retryable,
      preExecution: error.preExecution,
    });
  }
}
```

### 3. Attach a browser driver *(optional)*

Wrap Playwright, Puppeteer, or Electron `WebContents` in `PageDriver` to unlock `BrowserTransport`, cold-start cookie harvesting, and `LiveDiscovery`:

```ts
import type { PageDriver } from 'metagraph';

const pageDriver: PageDriver = {
  evaluate: (script, args = []) =>
    page.evaluate(({ s, a }) => (0, eval)(s)(...a), { s: script, a: args }),
  cookies: (urls) => page.context().cookies(urls ? [...urls] : undefined),
  goto: async (url, opts) => {
    await page.goto(url, { timeout: opts?.timeoutMs ?? 30_000 });
  },
  url: () => page.url(),
};
```

> [!TIP]
> See [Getting Started](docs/getting-started.md) for full production setup (remote ETag sync, `persistOverrideFile`, `autoDiscover`, proxy config, and offline unit testing with fake adapters).

---

## Architecture at a Glance

```mermaid
flowchart LR
    Caller["Caller"] --> Exec["GraphExecutor"]
    Exec --> Reg["OperationRegistry\n(Runtime > Override > Bundled)"]
    Exec --> Sess["SessionStore\n(CookieJar + Actor Guard + TTL)"]
    Exec --> Seam{"TransportAdapter Seam\n(http | browser | auto)"}
    Seam --> HTTP["HttpTransport\n(Axios + Proxy + Strict TLS)"]
    Seam --> BRW["BrowserTransport\n(PageDriver: XHR / Relay)"]
    HTTP --> Parse["parseWireResponse\n(NDJSON + @defer/@stream)"]
    BRW --> Parse
    Parse -->|OK| Out["ExecutionResult"]
    Parse -->|preExecution drift| Heal["LiveDiscovery\n(SingleFlight + 1 Retry)"]
    Heal --> Reg
```

---

## Package Exports

| Entrypoint | Format | Output | Declarations |
| --- | --- | --- | --- |
| `metagraph` | ESM (`import`) | `dist/index.js` (`144 KB`) | `dist/index.d.ts` (`35 KB`) |
| `metagraph` | CJS (`require`) | `dist/index.cjs` (`147 KB`) | `dist/index.d.cts` (`35 KB`) |
| `metagraph/cli` | ESM binary (`metagraph`) | `dist/cli/index.js` (`51 KB`) | — |

- **Runtime dependencies (4):** `axios`, `form-data`, `https-proxy-agent`, `socks-proxy-agent`
- **Optional peer dependencies:** `ws`, `libsignal`, `fluent-ffmpeg`, `ffmpeg-static`

---

## CLI Commands

Zero external CLI dependencies (built on Node.js `node:util` `parseArgs`).

| Command | Purpose |
| --- | --- |
| `metagraph harvest --har <file> [--base <dir>] --out <file>` | Extract channel-aware `docId`, Relay flags, and argument names from HAR 1.2 (auto-redacts secrets) |
| `metagraph harvest --bundle <dir> [--base <dir>] --out <file>` | Scan `.js` / `.mjs` / `.cjs` chunks for persisted request blocks and argument names |
| `metagraph diff --base <dir> --candidate <file> [--json]` | Diff candidate overrides against a base registry with `flagPresets` resolved |
| `metagraph validate <dir>` | Validate index, presets, numeric IDs, duplicate keys, and same-channel `friendlyName` collisions |

Full flags, `--json` output shape, and exit codes: [CLI Reference](docs/cli-reference.md).

---

## Documentation

Browse the full documentation hub at [docs/README.md](docs/README.md):

| Section | Guide | Covers |
| --- | --- | --- |
| **Tutorial** | [Getting Started](docs/getting-started.md) | 5-minute setup, full production config, offline testing with fakes |
| **Guide** | [Wire Profile](docs/wire-profile.md) | Complete `WireProfile` keys, defaults, and private override loading |
| **Guide** | [Registry & Discovery](docs/registry-and-discovery.md) | `OperationSpec` schema, merge order, ETag + TTL sync, `LiveDiscovery` |
| **Guide** | [Transports & Sessions](docs/transport-and-sessions.md) | `HttpTransport`, proxy/TLS, Playwright/Puppeteer/Electron drivers, actor safety |
| **Guide** | [Error Handling](docs/error-handling.md) | 12-category `MetaGraphError` matrix, recovery recipes, `allowErrorFrames` |
| **Reference** | [API Reference](docs/api-reference.md) | Complete signatures, options, defaults, and exported TypeScript types |
| **Reference** | [CLI Reference](docs/cli-reference.md) | Flags, `ManifestDiffReport` JSON schema, exit codes, CI workflow |
| **Explanation** | [Architecture](docs/architecture.md) | 4 deep seams, request/self-healing sequence diagram, directory layout |

---

## Development

```bash
pnpm run typecheck   # Strict tsc --noEmit (exactOptionalPropertyTypes, noUncheckedIndexedAccess)
pnpm run lint        # ESLint 9 (max-depth: 2, zero any, no-console in core/registry)
pnpm test            # Vitest unit & contract test suite (100% offline, fake adapters)
pnpm run build       # Dual ESM/CJS bundle, .d.ts/.d.cts declarations, and CLI binary
```

---

## Versioning & Policies

MetaGraph follows [Semantic Versioning](https://semver.org/). While in `0.x`, minor versions may introduce breaking API changes documented in [CHANGELOG.md](CHANGELOG.md).

[Changelog](CHANGELOG.md) &middot; [Contributing](CONTRIBUTING.md) &middot; [Security Policy](SECURITY.md) &middot; [License (MIT)](LICENSE)
