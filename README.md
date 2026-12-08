<h1 align="center">MetaGraph</h1>

<p align="center">
  <strong>A modular TypeScript SDK for persisted GraphQL/Relay domains, headless mobile APIs, E2EE messaging, and live self-healing registries.</strong>
</p>

<p align="center">
  <a href="https://github.com/Thanhh2615/metagraph/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Thanhh2615/metagraph/ci.yml?branch=main&style=flat-square&label=CI&labelColor=141414&color=22c55e" alt="CI Status" /></a>
  <a href="https://github.com/Thanhh2615/metagraph/releases/latest"><img src="https://img.shields.io/github/v/release/Thanhh2615/metagraph?style=flat-square&label=Release&labelColor=141414&color=38bdf8" alt="Latest Release" /></a>
  <a href="#requirements"><img src="https://img.shields.io/badge/Node-%3E%3D20.0.0-4ade80?style=flat-square&labelColor=141414" alt="Node >= 20.0.0" /></a>
  <a href="docs/api-reference.md"><img src="https://img.shields.io/badge/TypeScript-Strict-3178c6?style=flat-square&labelColor=141414" alt="Strict TypeScript" /></a>
  <a href="#package-exports"><img src="https://img.shields.io/badge/Module-ESM%20%2B%20CJS-a78bfa?style=flat-square&labelColor=141414" alt="ESM and CJS" /></a>
  <a href="#package-exports"><img src="https://img.shields.io/badge/Deps-4%20Core-38bdf8?style=flat-square&labelColor=141414" alt="4 Core Dependencies" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-AGPL--3.0-e6e6e6?style=flat-square&labelColor=141414" alt="AGPL-3.0 License" /></a>
</p>

<p align="center">
  <a href="#installation">Installation</a> &middot;
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#web-domains--top-level-apis">Domains</a> &middot;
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
| Hardcoded `doc_id`s scattered across source code | Declarative **3-layer JSON registry** (`runtime > override > bundled`) + shared `flagPresets` across 241 operations |
| Full app rebuilds whenever an upstream hash rotates | **Remote ETag + TTL sync**, **live browser self-healing** (`LiveDiscovery`), and an offline **CLI** (`harvest`, `diff`, `validate`) |
| Separate code paths for Node HTTP vs. browser tabs | Single **`TransportAdapter` seam** (`http` \| `browser` \| `auto`) with a 4-method `PageDriver` |
| Duplicate mutations, leaked cookies, or actor mix-ups | Query-only retries, pre-execution drift checks, `expectedActorId` guards, and isolated `{ anonymous: true }` mode |
| Fragile multi-frame parsers & fragmented SDK layers | Unified **NDJSON / `@defer` / `@stream` parser**, **12 typed web domains**, headless **`metagraph/mobile`**, and **`metagraph/e2ee`** |

> [!IMPORTANT]
> `DEFAULT_WIRE_PROFILE`, `DEFAULT_MOBILE_PROFILE`, `DEFAULT_E2EE_PROFILE`, and the bundled `registry/` ship with **neutral placeholder defaults** (`*.example.invalid`, `chat.invalid`). Inject your own wire profile overrides and external manifest directory at runtime. See [Wire Profile Guide](docs/wire-profile.md).

---

## Key Features

- **16 Top-Level OOP APIs & 12 Web Domain Namespaces:** Batteries-included workflows exposed directly on `client` (`auth`, `account`, `setting`, `upload`, `post`, `comment`, `reaction`, `share`, `story`, `group`, `page`, `friend`, `business`, `recovery`, `livestream`, `utils`) plus standalone tree-shakeable domain functions accepting `client.domainContext`, backed by `232` declarative operations (`registry/web/*.json`). See [Web Domains Guide](docs/domains.md).
- **Headless Mobile & E2EE Subpaths:** Opt-in `metagraph/mobile` (RSA+AES password encryption, lazy device catalogs, ranked stop latch, TOCTOU-safe uploads) and `metagraph/e2ee` (`Noise_XX_25519_AESGCM_SHA256`, binary XML codec, Encrypt-then-MAC media, `0o600` device state, lazy `ws`/`libsignal` peers). See [Mobile & E2EE Guide](docs/mobile-and-e2ee.md).
- **Unified Transport & Self-Healing Registry:** Execute via `HttpTransport`, `BrowserTransport`, or `auto` routing over a 3-layer manifest store (`runtime > local/remote ETag override > bundled`) with single-flight `LiveDiscovery` recovery strictly on pre-execution drift (`stale_operation` / `schema_drift`).
- **Actor-Safe Session & Protocol Engine:** Separate account UID from active actor ID, validate `expectedActorId` pre- and post-fetch, isolate `{ anonymous: true }` requests cleanly, strip anti-hijack prefixes safely (blocking `__proto__`/`constructor`/`prototype`), and surface a 12-category `MetaGraphError` taxonomy.
- **Minimal Footprint & Zero-Dep CLI:** Only **4** core runtime dependencies, dual ESM + CJS with `.d.ts` / `.d.cts` passing `skipLibCheck: false`, strict TypeScript (`0 any`), and a built-in `metagraph` CLI (`harvest`, `diff`, `validate`).

---

## Requirements

- **Node.js** `>= 20.0.0`
- **TypeScript** `>= 5.0` *(optional, full strict types bundled with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`)*

---

## Installation

Install directly from a [GitHub Release](https://github.com/Thanhh2615/metagraph/releases) tarball:

```bash
# pnpm (recommended)
pnpm add https://github.com/Thanhh2615/metagraph/releases/download/v0.3.0/metagraph-0.3.0.tgz

# npm
npm install https://github.com/Thanhh2615/metagraph/releases/download/v0.3.0/metagraph-0.3.0.tgz

# yarn
yarn add https://github.com/Thanhh2615/metagraph/releases/download/v0.3.0/metagraph-0.3.0.tgz
```

Every GitHub Release attaches a `SHA256SUMS.txt` file for tarball verification. To build from source instead:

```bash
git clone https://github.com/Thanhh2615/metagraph.git
cd metagraph
pnpm install && pnpm run build
```

Dual ESM and CommonJS imports are supported across `metagraph`, `metagraph/mobile`, and `metagraph/e2ee`.

---

## Web Domains & Top-Level APIs

`MetaGraph` binds 16 top-level `*Api` modules directly to `client.domainContext`. All 12 domain namespaces are also exported from `'metagraph'` as standalone functions `fn(client.domainContext, ...)`.

| Domain | Scope & Highlights | Guide |
| --- | --- | --- |
| `auth` | Cookie parsing/injection, credential login FSM, local RFC 6238 TOTP (`generateTotp`), batch UID liveness | [Web Domains — `auth`](docs/domains.md#1-auth--cookies-credentials-local-2fa--uid-liveness) |
| `account` | Profile fields/sections, bulk route tokens, password/2FA rotation, `switchActor`, discovery scans | [Web Domains — `account`](docs/domains.md#2-account--profiles-security-2fa-rotation--actor-switching) |
| `media` | Symlink/size-guarded `readSafeMediaFile`, photo upload, 3-step resumable `uploadVideo` & copyright precheck | [Web Domains — `media`](docs/domains.md#3-media--safe-file-guard-photos--3-step-resumable-video) |
| `posts` | Personal, anonymous group, scheduled business, story, marketplace, and reel publishing + 11 feed modes | [Web Domains — `posts`](docs/domains.md#4-posts--publishing-reels-stories-marketplace--feeds) |
| `comments` | Paginated comment reads, replies, anonymous group comments, video comments, and livestream pinning | [Web Domains — `comments`](docs/domains.md#5-comments--listing-threaded-replies--livestream-pinning) |
| `interactions` | Canonical reactions (`REACTION_TYPE_IDS`), wall/group/story reshares, and story reactions/replies | [Web Domains — `interactions`](docs/domains.md#6-interactions--reactions-reshares--stories) |
| `groups` | Vanity slug resolution, membership questions, cross-group feed, pending post/member moderation, roles | [Web Domains — `groups`](docs/domains.md#7-groups--discovery-membership-feeds--moderation) |
| `pages` | Managed/switcher/ad listings, settings, REST + `ServerRedirect` name change, role invites/OTP removal | [Web Domains — `pages`](docs/domains.md#8-pages--listings-settings-name-change--admin-roles) |
| `friends` | Paginated friends, search, requests, suggestions, birthday lookups, and spun birthday wishes | [Web Domains — `friends`](docs/domains.md#9-friends--directory-requests--birthday-wishes) |
| `business` | `BusinessTokenStore`, `BusinessGraphClient` retry/origin guard, `summarizeAccountQuality`, 22 asset ops | [Web Domains — `business`](docs/domains.md#10-business--scoped-tokens-graph-client--account-quality) |
| `recovery` | `account_lock` & `identity_verification` FSMs with `PhoneVerifier`, `CaptchaSolver`, `MailInbox` | [Web Domains — `recovery`](docs/domains.md#11-recovery--identity-lock--verification-state-machines) |
| `livestream` | Broadcast lifecycle, `sendViewHeartbeat`, lazy FFmpeg RTMP streamer (`redactRtmpUrl`), session monitor | [Web Domains — `livestream`](docs/domains.md#12-livestream--broadcast-lifecycle-heartbeats--lazy-rtmp) |

---

## Quick Start

### 1. Execute top-level API methods or raw persisted operations

`MetaGraph.create(...)` (or `createMetaGraph(...)`) exposes 16 top-level OOP APIs (`client.auth`, `client.account`, `client.post`, `client.group`, etc.) directly over `client.domainContext`. For tree-shakeable functional calls, import any of the 12 domain namespaces from `'metagraph'` and pass `client.domainContext`.

```ts
import { MetaGraph } from 'metagraph';

interface FeedPage {
  readonly edges: readonly { readonly node: { readonly id: string } }[];
}

const client = await MetaGraph.create({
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

const header = await client.account.scanProfileHeader('10001');
const published = await client.post.postToPersonal({ message: 'Hello MetaGraph' });
const result = await client.execute<FeedPage>('feed.listItems', { count: 20 });
console.log(header.name, published.postId, result.data.edges.length, { healed: result.healed, docId: result.docId });
```

### 2. Handle structured errors

```ts
import { MetaGraphError } from 'metagraph';

declare const client: Awaited<ReturnType<typeof import('metagraph').createMetaGraph>>;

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
import type { PageCookie, PageDriver } from 'metagraph';

declare const page: {
  evaluate<R>(fn: (arg: { s: string; a: readonly unknown[] }) => R, arg: { s: string; a: readonly unknown[] }): Promise<R>;
  context(): { cookies(urls?: string[]): Promise<PageCookie[]> };
  goto(url: string, opts?: { timeout?: number }): Promise<unknown>;
  url(): string;
};

export const pageDriver: PageDriver = {
  evaluate: <T = unknown>(script: string, args: readonly unknown[] = []) =>
    page.evaluate(({ s, a }) => (0, eval)(s)(...a) as T, { s: script, a: args }),
  cookies: (urls) => page.context().cookies(urls ? [...urls] : undefined),
  goto: async (url, opts) => {
    await page.goto(url, { timeout: opts?.timeoutMs ?? 30_000 });
  },
  url: () => page.url(),
};
```

> [!TIP]
> See [Getting Started](docs/getting-started.md), [Web Domains](docs/domains.md), and [Mobile & E2EE](docs/mobile-and-e2ee.md) for production setup, headless mobile flows, and E2EE channel examples.

---

## Architecture at a Glance

```mermaid
flowchart LR
    Caller["Caller / client.<api>"] --> Exec["GraphExecutor"]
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
| `metagraph` | ESM (`import`) | `dist/index.js` (`617.27 KB`) | `dist/index.d.ts` (`290.19 KB`) |
| `metagraph` | CJS (`require`) | `dist/index.cjs` (`620.89 KB`) | `dist/index.d.cts` (`290.19 KB`) |
| `metagraph/mobile` | ESM (`import`) | `dist/mobile/index.js` (`107.22 KB`) | `dist/mobile/index.d.ts` (`34.07 KB`) |
| `metagraph/mobile` | CJS (`require`) | `dist/mobile/index.cjs` (`108.99 KB`) | `dist/mobile/index.d.cts` (`34.07 KB`) |
| `metagraph/e2ee` | ESM (`import`) | `dist/e2ee/index.js` (`145.89 KB`) | `dist/e2ee/index.d.ts` (`48.54 KB`) |
| `metagraph/e2ee` | CJS (`require`) | `dist/e2ee/index.cjs` (`148.47 KB`) | `dist/e2ee/index.d.cts` (`48.54 KB`) |
| `metagraph/cli` | ESM binary (`metagraph`) | `dist/cli/index.js` (`52.46 KB`) | — |

- **Runtime dependencies (4):** `axios`, `form-data`, `https-proxy-agent`, `socks-proxy-agent`
- **Optional peer dependencies:** `ws`, `libsignal` (for `metagraph/e2ee` default socket/Signal peers), `fluent-ffmpeg`, `ffmpeg-static` (for `client.livestream` default RTMP streaming)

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
| **Guide** | [Web Domains](docs/domains.md) | All 12 web domain namespaces & 16 `client.<api>` facades, signatures, and strict TS examples |
| **Guide** | [Mobile & E2EE](docs/mobile-and-e2ee.md) | `metagraph/mobile`, `metagraph/e2ee`, password/media crypto, optional peers |
| **Guide** | [Wire Profile](docs/wire-profile.md) | `WireProfile`, `MobileWireProfile`, `E2EEWireProfile` defaults & overrides |
| **Guide** | [Registry & Discovery](docs/registry-and-discovery.md) | `OperationSpec` schema, merge order, ETag + TTL sync, `LiveDiscovery` |
| **Guide** | [Transports & Sessions](docs/transport-and-sessions.md) | `HttpTransport`, proxy/TLS, Playwright/Puppeteer/Electron drivers, actor safety |
| **Guide** | [Error Handling](docs/error-handling.md) | 12-category `MetaGraphError` matrix, recovery recipes, `allowErrorFrames` |
| **Reference** | [API Reference](docs/api-reference.md) | Complete signatures, options, defaults, and exported TypeScript symbols |
| **Reference** | [CLI Reference](docs/cli-reference.md) | Flags, `ManifestDiffReport` JSON schema, exit codes, CI workflow |
| **Explanation** | [Architecture](docs/architecture.md) | 4 deep seams, request/self-healing sequence diagram, directory layout |

---

## Development

```bash
pnpm run typecheck   # Strict tsc --noEmit on src/ and test/ (tsconfig.test.json)
pnpm run lint        # ESLint 9 (max-depth: 4, zero any, no-console in core/registry/domains/mobile/e2ee)
pnpm test            # Vitest unit & contract test suite (100% offline, fake adapters)
pnpm run build       # Dual ESM/CJS bundle, .d.ts/.d.cts declarations, and CLI binary
```

---

## Versioning & Policies

MetaGraph follows [Semantic Versioning](https://semver.org/). While in `0.x`, minor versions may introduce breaking API changes documented in [CHANGELOG.md](CHANGELOG.md).

**License:** MetaGraph is licensed under the **GNU Affero General Public License v3.0 (`AGPL-3.0-only`)** — see [LICENSE](LICENSE) *(earlier releases `<= v0.2.0` remain under MIT)*. Commercial licensing for proprietary or closed-source network services is available by contacting the maintainer via [GitHub](https://github.com/Thanhh2615/metagraph/issues).

[Changelog](CHANGELOG.md) &middot; [Contributing](CONTRIBUTING.md) &middot; [Security Policy](SECURITY.md) &middot; [License (AGPL-3.0)](LICENSE)
