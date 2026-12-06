# MetaGraph

A lightweight, strictly typed TypeScript SDK for executing persisted GraphQL/Relay operations over pluggable HTTP and browser transports, backed by a declarative 3-layer operation registry and live runtime self-healing.

## Highlights

- **Unified Transport Seam:** Write domain operations once and run them over pure Node.js HTTP (`HttpTransport`), an injected browser page (`BrowserTransport`), or `auto` routing without duplicating business logic.
- **3-Layer Operation Registry:** Keep volatile `docId`s, shared Relay feature flags, default variables, and candidate response extraction paths outside application code (`runtimeCache > local/remote override > bundled manifest`).
- **Remote Hot-Patching (ETag + TTL):** Pull manifest updates from any HTTP endpoint with `If-None-Match` validation, atomic disk caching, and resilient offline fallback that never crashes startup.
- **Live Self-Healing (`LiveDiscovery`):** When a browser driver is attached and an upstream endpoint rejects a persisted query before execution (`stale_operation` or `schema_drift`), automatically resolve updated metadata from the live module loader with single-flight deduplication and a strict 1-retry cap.
- **Unified Wire Response Parser:** Handles anchored anti-hijack prefixes, raw control characters inside JSON strings, NDJSON, concatenated JSON frames, Relay `@defer`/`@stream` incremental merging, prototype-pollution protection, and structured numeric/object error envelopes.
- **Actor-Safe Session Store:** Separates primary account identity from active actor context, validates `expectedActorId` before dispatch, enforces strict opt-in for anonymous requests (zero silent downgrades, zero cookie leaks), and deduplicates concurrent token refreshes via `SingleFlight` with per-caller `AbortSignal` isolation.
- **Minimal Footprint:** Only **4** runtime dependencies (`axios`, `form-data`, `https-proxy-agent`, `socks-proxy-agent`), dual ESM + CJS builds with `.d.ts`/`.d.cts` declarations, and zero runtime browser or CLI framework lock-in.
- **Zero-Dependency Manifest CLI (`metagraph`):** Harvest redacted structural metadata from HAR captures or JS bundles, diff manifests with preset resolution, and validate registry directories.

## Requirements

- Node.js `>= 20.0.0`
- `pnpm` (recommended)

## Installation

```bash
pnpm add metagraph
```

Optional peer dependencies are only needed if you opt into future subpath features:

- `ws`, `libsignal` (encrypted realtime channels)
- `fluent-ffmpeg`, `ffmpeg-static` (RTMP media streaming)

## Quick Start

MetaGraph ships with neutral placeholder endpoints in `DEFAULT_WIRE_PROFILE` and a minimal sample registry under `registry/`. Supply your own `wireProfile` and external manifest directory (or remote override URL) at initialization time:

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({
  wireProfile: {
    origins: {
      web: 'https://your-graph-host.example',
      business: 'https://business.your-graph-host.example',
    },
    headers: {
      friendlyName: 'x-graph-friendly-name',
    },
    formKeys: {
      friendlyName: 'req_friendly_name',
      csrfToken: 'csrf_token',
    },
  },
  session: {
    cookies: process.env.SESSION_COOKIES,
    actorId: process.env.ACTIVE_ACTOR_ID,
    tokenTtlMs: 300_000,
  },
  mode: 'auto', // 'http' | 'browser' | 'auto'
  registry: {
    bundledDir: './private-registry',
    overrideFile: './ops-override.json',
    persistOverrideFile: './ops-override.json',
    remote: {
      url: 'https://cdn.example/metagraph/overrides.json',
      cacheFile: './.cache/overrides.json',
      ttlMs: 3_600_000,
    },
    syncOnInit: true,
    autoDiscover: true,
  },
});

const result = await client.execute('feed.listItems', { count: 20 });
console.log(result.data, result.healed);
```

### Attaching a Browser Driver (`PageDriver`)

MetaGraph never binds to a specific automation library. Wrap Playwright, Puppeteer, or Electron `WebContents` in the 4-method `PageDriver` interface:

```ts
import type { PageDriver } from 'metagraph';

const pageDriver: PageDriver = {
  evaluate: (script, args = []) =>
    playwrightPage.evaluate(
      ({ src, params }) => (0, eval)(src)(...params),
      { src: script, params: args },
    ),
  cookies: (urls) => playwrightPage.context().cookies(urls ? [...urls] : undefined),
  goto: async (url, opts) => {
    await playwrightPage.goto(url, { timeout: opts?.timeoutMs });
  },
  url: () => playwrightPage.url(),
};
```

> `PageDriver.evaluate` receives standalone parenthesized JS function expressions (`(async function (...args) { ... })`) invoked with spread `args` -- no unsafe variable string interpolation and no base64 obfuscation.

## CLI (`metagraph`)

Use the built-in CLI to maintain operation manifests outside application code:

```bash
# Extract docIds, Relay flags, and top-level argument names from a HAR capture
# (cookies, headers, tokens, and arbitrary user values are stripped automatically)
metagraph harvest --har ./capture.har --base ./registry --out ./ops-override.json

# Extract persisted request descriptors from JS bundle chunks
metagraph harvest --bundle ./chunks --base ./registry --out ./ops-override.json

# Compare a harvested override against a base registry (resolves flagPresets)
metagraph diff --base ./registry --candidate ./ops-override.json
metagraph diff --base ./registry --candidate ./ops-override.json --json

# Validate index, presets, and all domain manifest files
metagraph validate ./registry
```

## Architecture Overview

```mermaid
flowchart LR
    Caller["Caller / Domain Module"] --> Exec["GraphExecutor"]
    Exec --> Reg["OperationRegistry\n(Runtime > Override > Bundled)"]
    Exec --> Sess["SessionStore\n(CookieJar + Actor Guard + TTL)"]
    Exec --> Seam{"TransportAdapter Seam\n(http | browser | auto)"}
    Seam --> HTTP["HttpTransport\n(Axios + Proxy + Strict TLS)"]
    Seam --> BRW["BrowserTransport\n(PageDriver: XHR / Relay)"]
    HTTP --> Parse["parseWireResponse\n(NDJSON + @defer/@stream)"]
    BRW --> Parse
    Parse -->|OK| Out["ExecutionResult<T>"]
    Parse -->|preExecution drift| Heal["LiveDiscovery\n(SingleFlight + 1 Retry)"]
    Heal --> Reg
```

See the full guides under `docs/`:

- [Architecture & Safety Invariants](./docs/architecture.md)
- [Operation Registry, Remote Sync & Live Discovery](./docs/registry-and-discovery.md)

## Development

```bash
pnpm install
pnpm run typecheck   # tsc --noEmit (strict + exactOptionalPropertyTypes + noUncheckedIndexedAccess)
pnpm run lint        # eslint src test
pnpm test            # vitest run
pnpm run build       # tsup (dual ESM + CJS + .d.ts/.d.cts + CLI binary)
```

## Documentation & Policies

- [CHANGELOG.md](./CHANGELOG.md)
- [CONTRIBUTING.md](./CONTRIBUTING.md)
- [SECURITY.md](./SECURITY.md)
- [LICENSE](./LICENSE)

## License

MIT -- see [LICENSE](./LICENSE).
