# MetaGraph Documentation

MetaGraph documentation follows four categories so you can jump straight to what you need.

## Documentation Map

### Tutorial
- **[Getting Started](getting-started.md)** — Install the package, wire a `WireProfile`, author a manifest registry, run your first typed query/mutation, call `client.<api>` facades or standalone domain functions, and write offline unit tests.

### Guides
- **[Web Domains](domains.md)** — Complete usage guide and method tables for all 12 web domain namespaces (`auth`, `account`, `media`, `posts`, `comments`, `interactions`, `groups`, `pages`, `friends`, `business`, `recovery`, `livestream`) and the 16 top-level `MetaGraph` `*Api` modules.
- **[Mobile & E2EE](mobile-and-e2ee.md)** — Headless `metagraph/mobile` client, device catalogs, password crypto, stop latch, `metagraph/e2ee` Noise/Signal messaging, and optional peer installation.
- **[Wire Profile](wire-profile.md)** — Override neutral placeholder origins, paths, headers, form/cookie keys, token patterns, and `MobileWireProfile` / `E2EEWireProfile` settings without leaking secrets into source control.
- **[Registry & Discovery](registry-and-discovery.md)** — Author `OperationSpec` entries, compose shared `flagPresets`, sync remote overrides via ETag + TTL, and enable `LiveDiscovery` self-healing.
- **[Transports & Sessions](transport-and-sessions.md)** — Route across `HttpTransport` and `BrowserTransport`, configure HTTP/HTTPS/SOCKS proxies with strict TLS, adapt Playwright/Puppeteer/Electron, switch actors safely, and isolate anonymous calls.
- **[Error Handling](error-handling.md)** — Classify failures across all 12 `MetaGraphError` categories, respect the `preExecution` contract, handle partial data with `allowErrorFrames`, and wire production recovery loops.

### Reference
- **[API Reference](api-reference.md)** — Complete catalog of every function, class, constant, and TypeScript type exported from `metagraph`, `metagraph/mobile`, `metagraph/e2ee`, and `metagraph/cli`.
- **[CLI Reference](cli-reference.md)** — Flags, safety guarantees, stdout / `--json` schemas, exit codes, and CI manifest update workflow for `metagraph`.

### Explanation
- **[Architecture](architecture.md)** — The 4 modular seams (`WireProfile`, `OperationRegistry`, `TransportAdapter`, `HostDrivers`), request/healing sequence diagram, core safety invariants, and repository layout.

---

## Quick Paths by Task

| Goal | Start Here |
| --- | --- |
| Run a first request from scratch | [Getting Started](getting-started.md) |
| Use `client.<api>.*` or standalone domain functions (`posts`, `groups`, `pages`, `business`, etc.) | [Web Domains](domains.md) |
| Use headless `metagraph/mobile` or encrypted `metagraph/e2ee` | [Mobile & E2EE](mobile-and-e2ee.md) |
| Connect MetaGraph to a real GraphQL/Relay, mobile, or E2EE host | [Wire Profile](wire-profile.md) |
| Update rotated `docId`s from a browser capture | [CLI Reference — `harvest`](cli-reference.md#harvest) |
| Auto-sync manifests from a CDN without redeploying | [Registry & Discovery — Remote Sync](registry-and-discovery.md#3-remote-override-sync-etag--ttl) |
| Plug in Playwright, Puppeteer, or Electron | [Transports & Sessions — Adapters](transport-and-sessions.md#adapter-snippets) |
| Switch acting profile without cross-actor races | [Transports & Sessions — Actor Guard](transport-and-sessions.md#sessionstore-rules) |
| Handle `auth`, `checkpoint`, or `rate_limit` | [Error Handling — Recovery Recipe](error-handling.md#production-recovery-pattern) |

---

[Back to README](../README.md) &middot; [Next: Getting Started](getting-started.md)
