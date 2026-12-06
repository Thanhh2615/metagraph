# Wire Profile

`WireProfile` is the single seam isolating all protocol-specific origins, endpoint paths, HTTP headers, form parameter keys, cookie names, browser runtime module identifiers, and HTML token regexes.

`DEFAULT_WIRE_PROFILE` intentionally contains **neutral placeholder values** (`*.example.invalid`) so the library carries zero hardcoded vendor endpoints.

---

## Merging Overrides

Pass a partial `WireProfileOverride` to `createMetaGraph({ wireProfile })` or call `mergeWireProfile(override)` directly. Merging is **shallow per top-level section** — omitted keys inside a section inherit from `DEFAULT_WIRE_PROFILE`.

```ts
import { mergeWireProfile, type WireProfileOverride } from 'metagraph';

const override: WireProfileOverride = {
  origins: {
    web: 'https://app.example.com',
    business: 'https://biz.example.com',
  },
  cookies: {
    userId: 'uid',
    activeActorId: 'aid',
  },
};

const profile = mergeWireProfile(override);
// profile.origins.graph still inherits 'https://graph.example.invalid'
```

> [!WARNING]
> Because section merging is shallow on arrays, overriding `htmlTokenPatterns.csrf` replaces the entire `csrf` `RegExp[]` list (other keys like `htmlTokenPatterns.lsd` stay untouched).

---

## Profile Sections & Defaults

### `origins`

| Key | Default |
| --- | --- |
| `web` | `https://web.example.invalid` |
| `business` | `https://business.example.invalid` |
| `graph` | `https://graph.example.invalid` |
| `upload` | `https://upload.example.invalid` |
| `videoUpload` | `https://media-upload.example.invalid` |
| `edgeVideoUpload` | `https://edge-upload.example.invalid` |
| `mobileGraph` | `https://mobile-graph.example.invalid` |
| `adsGraph` | `https://ads-graph.example.invalid` |
| `realtimeSocket` | `wss://realtime.example.invalid/ws/chat` |

### `paths`

| Key | Default |
| --- | --- |
| `graphql` | `/api/graphql/` |
| `bulkRoute` | `/ajax/bulk-route-definitions/` |
| `legacyUserInfo` | `/chat/user_info/` |
| `photoUpload` | `/ajax/react_composer/attachments/photo/upload/` |
| `commentUpload` | `/ajax/ufi/upload/` |
| `switchProfile` | `/profile_switcher/switch_profile/` |
| `bootloader` | `/ajax/bootloader-endpoint/` |

### `headers`

| Key | Default | Role |
| --- | --- | --- |
| `friendlyName` | `x-graph-friendly-name` | Header name carrying `spec.friendlyName` |
| `lsd` | `x-graph-lsd` | Header name carrying the LSD token |
| `asbdId` | `x-client-asbd-id` | Client build identifier header name |
| `asbdValue` | `129477` | Value sent under `asbdId` |
| `userAgent` | Chrome 130 Windows UA | User-Agent for authenticated HTTP requests |
| `anonymousUserAgent` | Safari 16.6 macOS UA | User-Agent for `{ anonymous: true }` requests |
| `secChUa` | `"Chromium";v="130", ...` | Value sent for standard `sec-ch-ua` header |
| `secChUaMobile` | `?0` | Value sent for standard `sec-ch-ua-mobile` header |
| `secChUaPlatform` | `"Windows"` | Value sent for standard `sec-ch-ua-platform` header |

### `formKeys`

| Key | Default | Key | Default |
| --- | --- | --- | --- |
| `docId` | `doc_id` | `rev` | `__rev` |
| `clientDocId` | `client_doc_id` | `spinR` | `__spin_r` |
| `friendlyName` | `req_friendly_name` | `spinB` | `__spin_b` |
| `callerClass` | `req_caller_class` | `spinT` | `__spin_t` |
| `variables` | `variables` | `dyn` | `__dyn` |
| `csrfToken` | `csrf_token` | `csr` | `__csr` |
| `csrfTokenAlt` | `csrf_token_alt` | `hsi` | `__hsi` |
| `lsdToken` | `lsd` | `clientReq` | `__client_req` |
| `jazoest` | `jazoest` | `crn` | `__crn` |
| `actorId` | `av` | `ccg` | `__ccg` |
| `userId` | `__user` | `serverTimestamps` | `server_timestamps` |
| `asyncFlag` | `__a` | `businessId` | `__bid` |
| `reqCounter` | `__req` | `analyticsTags` | `req_analytics_tags` |
| `hasteSession` | `__hs` | `qplFlowIds` | `qpl_active_flow_ids` |

### `cookies`

| Key | Default | Usage |
| --- | --- | --- |
| `userId` | `session_uid` | Primary authenticated account ID |
| `activeActorId` | `actor_uid` | Secondary acting identity cookie (e.g. switched profile) |
| `sessionSecret` | `session_secret` | Primary session secret cookie |
| `deviceToken` | `device_token` | Device token cookie |
| `browserToken` | `browser_token` | Browser token cookie |

### `runtimeModules` (Browser Context)

Module names resolved inside `BrowserTransport` and `LiveDiscovery` via the page's module loader:

| Key | Default |
| --- | --- |
| `bootloader` | `Bootloader` |
| `relayEnvironment` | `RelayEnvironment` |
| `currentUser` | `CurrentUser` |
| `currentUserInitial` | `CurrentUserInitialData` |
| `csrfToken` | `CsrfToken` |
| `csrfInitial` | `CsrfInitialData` |
| `siteData` | `SiteData` |
| `lsd` | `LSD` |

### `errorKeys`, `callerClasses` & Scalar Fields

| Field | Default |
| --- | --- |
| `errorKeys.traceId` | `trace_id` |
| `callerClasses.web` | `RelayModern` |
| `callerClasses.business` | `RelayModern` |
| `callerClasses.mobile` | `graphservice` |
| `relayFlagPrefix` | `__relay_internal__pv__` |
| `responsePrefixPattern` | `/^for\s*\(\s*;\s*;\s*\)\s*;/` |
| `graphApiVersion` | `v24.0` |

### `htmlTokenPatterns`

Ordered `readonly RegExp[]` capture arrays used by `SessionStore` when parsing bootstrap HTML. Every built-in pattern uses bounded quantifiers (`{1,512}`, `{0,4}`) to avoid catastrophic backtracking:

`csrf`, `csrfAlt`, `lsd`, `rev`, `spinR`, `spinB`, `spinT`, `hasteSession`, `hsi`.

---

## Keeping Private Profiles Outside Git

Load environment-specific wire profiles and manifests from an external path ignored by git:

```ts
import { pathToFileURL } from 'node:url';
import { createMetaGraph, type WireProfileOverride } from 'metagraph';

const profilePath = process.env.METAGRAPH_PROFILE_MODULE;
const registryDir = process.env.METAGRAPH_REGISTRY_DIR ?? './registry';

const mod = profilePath
  ? (await import(pathToFileURL(profilePath).href)) as { default: WireProfileOverride }
  : undefined;

const client = await createMetaGraph({
  ...(mod !== undefined ? { wireProfile: mod.default } : {}),
  registry: { bundledDir: registryDir },
});
```

---

[Prev: Getting Started](getting-started.md) &middot; [Next: Registry & Discovery](registry-and-discovery.md)
