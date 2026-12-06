# Transports & Sessions

MetaGraph separates request delivery (`TransportAdapter`) from authentication state (`SessionStore`) so the same operation code runs headless over Node.js HTTP or inside a live browser session.

---

## Transport Routing Modes

| `mode` | Behavior |
| --- | --- |
| `'auto'` *(default)* | Uses `HttpTransport` unless `spec.transport === 'browser'` (requires `drivers.page`) |
| `'http'` | Always uses `HttpTransport`; throws `validation` if `spec.transport === 'browser'` |
| `'browser'` | Always uses `BrowserTransport`; throws `validation` if `drivers.page` is missing |

Override routing per call with `client.execute(opKey, variables, { transport: 'http' | 'browser' })`.

---

## `HttpTransport`

- **Form serialization:** Encodes `WireProfile.formKeys` as `application/x-www-form-urlencoded` (or gzip-compressed body with `Content-Encoding: gzip` when `{ compress: true }`).
- **Headers & Client Hints:** Sends standard `sec-ch-ua`, `sec-ch-ua-mobile`, and `sec-ch-ua-platform` on authenticated calls; switches to `profile.headers.anonymousUserAgent` and drops client hints and cookies on `{ anonymous: true }`.
- **Proxy support (`ProxyConfig`):** Supports `http:`, `https:`, `socks:`, `socks4:`, `socks4a:`, `socks5:`, and `socks5h:` with optional credentials; rejects URLs with empty hostnames (`socks5:///path`).
  - `insecureTls` defaults to **`false`** (`rejectUnauthorized: true`).
  - `forceIpv4` defaults to **`true`** for predictable proxy DNS resolution.
- **Retry policy:** Jittered exponential backoff (`jitterRatio: 0.2`, `maxDelayMs: 5_000`) on transient socket/DNS errors or HTTP `502` / `503` / `504` **strictly for `kind: 'query'`**. Mutations execute **at most once**.

```ts
import { createMetaGraph } from 'metagraph';

const client = await createMetaGraph({
  proxy: {
    url: 'http://proxy.internal:8080',
    username: 'svc',
    password: 'replace-with-secret',
    insecureTls: false,
    forceIpv4: true,
  },
  timeoutMs: 25_000,
  maxRetries: 2,
});
```

---

## `BrowserTransport` & `PageDriver`

`BrowserTransport` runs readable, non-obfuscated parenthesized JavaScript function expressions through `PageDriver.evaluate(script, args)` with zero string interpolation or base64 encoding:

- **`browserStrategy: 'xhr'` *(default)*:** Same-origin `XMLHttpRequest` reading live tokens from `window.require(profile.runtimeModules.*)` with fallback to `SessionContext.tokens`. Respects explicit `actorId` from `SessionStore` on authenticated calls.
- **`browserStrategy: 'relay'`:** Dispatches through `RelayEnvironment.getNetwork().execute(...)` (authenticated calls only; rejects `{ anonymous: true }` with `validation`).
- **Channel-aware cookie harvesting:** `harvestSession({ channel: 'business' })` gathers cookies across both `profile.origins.business` and `profile.origins.web`.

### Adapter Snippets

**Playwright**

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

**Puppeteer**

```ts
import type { PageDriver } from 'metagraph';

const pageDriver: PageDriver = {
  evaluate: (script, args = []) =>
    page.evaluate((s, a) => (0, eval)(s)(...a), script, args),
  cookies: (urls) => page.cookies(...(urls ?? [])),
  goto: async (url, opts) => {
    await page.goto(url, { timeout: opts?.timeoutMs ?? 30_000 });
  },
  url: () => page.url(),
};
```

**Electron `WebContents`**

```ts
import type { PageDriver } from 'metagraph';

const pageDriver: PageDriver = {
  evaluate: (script, args = []) =>
    webContents.executeJavaScript(`(${script})(...${JSON.stringify(args)})`),
  cookies: async (urls) => {
    const ses = webContents.session.cookies;
    if (!urls?.length) return ses.get({});
    const lists = await Promise.all(urls.map((url) => ses.get({ url })));
    return lists.flat();
  },
  url: () => webContents.getURL(),
};
```

---

## Actor Switching & Anonymous Calls

```ts
// Switch acting identity safely (invalidates cached tokens & bumps cacheEpoch)
client.session.setActorId('20002');

// Assert identity before and after any token refresh
await client.execute('feed.createItem', { text: 'Hello' }, { expectedActorId: '20002' });

// Explicit anonymous call (empty Cookie header, withCredentials = false)
await client.execute('feed.listItems', { count: 5 }, { anonymous: true });

// Revert to primary userId cookie
client.session.setActorId(undefined);
```

---

## `SessionStore` Rules

1. **Account vs. Actor Context:** `userId` reads `profile.cookies.userId`; `activeActorId` resolves `actorIdOverride ?? profile.cookies.activeActorId ?? userId`.
2. **Actor Guard:** Passing `{ expectedActorId }` verifies identity **before** calling `fetcher` and **again** after any joined `SingleFlight` refresh completes, throwing `MetaGraphError('validation')` on mismatch.
3. **Epoch Cache Safety:** `setActorId()`, `invalidate()`, or identity cookie mutations increment `cacheEpoch`. In-flight refreshes started under an older epoch discard their cookie and cache write-back so they never poison a newer actor slot.
4. **Strict Anonymous Isolation:** Missing or expired cookies throw `MetaGraphError('auth')` (never downgrade silently). Passing `{ anonymous: true }` sends an empty `Cookie` header, skips browser token harvesting, and sets `xhr.withCredentials = false`.
5. **Per-Caller Abort Isolation:** Concurrent callers share one refresh via `SingleFlight`, while each caller's `AbortSignal` races independently — aborting caller A never cancels caller B.
6. **Healthy HTML Checkpoint Guard:** URL redirects to checkpoint routes and `<form action="...checkpoint">` always throw `'checkpoint'`; general checkpoint keyword scanning on raw HTML runs only when expected CSRF/LSD tokens are absent, preventing false positives from large minified `<script>` bundles.

---

[Prev: Registry & Discovery](registry-and-discovery.md) &middot; [Next: Error Handling](error-handling.md)
