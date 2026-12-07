# Wire Profile

`WireProfile` is the single seam isolating all protocol-specific origins, endpoint paths, HTTP headers, form parameter keys, cookie names, browser runtime module identifiers, and token/HTML extraction regexes. Separate subpath profiles (`MobileWireProfile` in `metagraph/mobile` and `E2EEWireProfile` in `metagraph/e2ee`) provide the same neutral isolation for mobile and encrypted messaging protocols.

`DEFAULT_WIRE_PROFILE`, `DEFAULT_MOBILE_PROFILE`, and `DEFAULT_E2EE_PROFILE` intentionally contain **neutral placeholder values** (`*.example.invalid`) so the library carries zero hardcoded vendor endpoints.

---

## Merging Web Overrides (`WireProfile`)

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
console.log(profile.origins.graph); // inherits 'https://graph.example.invalid'
```

> [!WARNING]
> Because section merging is shallow on arrays, overriding `htmlTokenPatterns.csrf` replaces the entire `csrf` `RegExp[]` list (other keys like `htmlTokenPatterns.lsd` stay untouched).

---

## Web Profile Sections & Defaults

### `origins`

| Key | Default |
| --- | --- |
| `web` | `https://web.example.invalid` |
| `business` | `https://business.example.invalid` |
| `graph` | `https://graph.example.invalid` |
| `altGraph` | `https://alt-graph.example.invalid` |
| `upload` | `https://upload.example.invalid` |
| `videoUpload` | `https://media-upload.example.invalid` |
| `edgeVideoUpload` | `https://edge-upload.example.invalid` |
| `graphVideo` | `https://graph-video.example.invalid` |
| `mobileGraph` | `https://mobile-graph.example.invalid` |
| `adsGraph` | `https://ads-graph.example.invalid` |
| `realtimeSocket` | `wss://realtime.example.invalid/ws/chat` |
| `e2eeRegister` | `https://reg-e2ee.example.invalid` |
| `mobileWeb` | `https://m.example.invalid` |

### `paths`

| Key | Default | Key | Default |
| --- | --- | --- | --- |
| `graphql` | `/api/graphql/` | `accountNameChange` | `/ajax/account/name/change/` |
| `bulkRoute` | `/ajax/bulk-route-definitions/` | `accountIdentify` | `/ajax/account/identify/` |
| `legacyUserInfo` | `/chat/user_info/` | `businessCreate` | `/ajax/business/create/` |
| `photoUpload` | `/ajax/react_composer/attachments/photo/upload/` | `pageSwitchFallback` | `/ajax/profile/switch/fallback/` |
| `commentUpload` | `/ajax/ufi/upload/` | `liveViewHeartbeat` | `/ajax/live/heartbeat/` |
| `switchProfile` | `/profile_switcher/switch_profile/` | `passwordReauth` | `/ajax/security/reauth/` |
| `bootloader` | `/ajax/bootloader-endpoint/` | `adsLibrary` | `/ads/library/` |
| `videoUploadStart` | `/ajax/video/upload/start/` | `loginIdentify` | `/login/identify/` |
| `videoUploadReceive` | `/ajax/video/upload/receive/` | `recoverInitiate` | `/recover/initiate/` |
| `videoUploadTransferPrefix` | `/ajax/video/upload/transfer/` | `checkpointMediaUploadPrefix` | `/ajax/checkpoint/media/upload/` |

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
| `videoChunkField` | `video_file_chunk` | `photoIdField` | `media_id` |
| `waterfallApp` | `client` | `passwordPrefix` | `#PWD_BROWSER` |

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

### `errorKeys`, `callerClasses`, `tokenPatterns` & Scalar Fields

| Field | Default |
| --- | --- |
| `errorKeys.traceId` | `trace_id` |
| `callerClasses.web` | `RelayModern` |
| `callerClasses.business` | `RelayModern` |
| `callerClasses.mobile` | `graphservice` |
| `relayFlagPrefix` | `__relay_internal__pv__` |
| `responsePrefixPattern` | `/^for\s*\(\s*;\s*;\s*\)\s*;/` |
| `tokenPatterns.businessAccessToken` | `/"apiAccessToken":"([^"]{1,1024})"/` |
| `tokenPatterns.adsToken` | `/TOK_ADS[A-Za-z0-9_-]{20,}/g` |
| `graphApiVersion` | `v24.0` |

### `htmlTokenPatterns`

Ordered `readonly RegExp[]` capture arrays used by `SessionStore` when parsing bootstrap HTML. Every built-in pattern uses bounded quantifiers (`{1,512}`, `{0,4}`) to avoid catastrophic backtracking:

`csrf`, `csrfAlt`, `lsd`, `rev`, `spinR`, `spinB`, `spinT`, `hasteSession`, `hsi`.

---

## Mobile & E2EE Wire Profiles

### `MobileWireProfile` (`metagraph/mobile`)

Pass `profile?: MobileWireProfileOverride` to `createMobileClient({ profile })` or call `mergeMobileProfile(override)`. Key sections & neutral defaults in `DEFAULT_MOBILE_PROFILE`:

| Section / Field | Neutral Default | Purpose |
| --- | --- | --- |
| `origins.{graph,altGraph,videoUpload,resumableUpload}` | `https://mobile-*.example.invalid` | GraphQL, REST, and chunked upload origins (also populates first-party `Authorization` allowlist) |
| `paths.{graphql,passwordKeyFetch,restLogin,photoUpload,videoUploadVersionPrefix}` | `/graphql`, `/pwd_key_fetch`, `/auth/login`, `/me/photos`, `/v2.3` | Mobile endpoint path suffixes |
| `appId`, `appSecret`, `clientName`, `packageName`, `passwordPrefix` | `'000000000000'`, `''`, `'APP_CLIENT'`, `'com.example.app'`, `'#PWD_APP'` | Application identity & password encryption prefix |
| `screenRootKey`, `screenActionKey`, `screenPayloadKey`, `loginScreenAppId`, `twoFactorScreenAppId` | `'screen_action'`, `'screen_bundle_action'`, `'screen_payload'`, `'com.example.screen.*'` | Screen flow parser keys & login/2FA flow identifiers |
| `headers`, `formKeys`, `uaTokens` | `X-Client-*`, `api_*`, `APPN`..`APPCA` | Wire header names, GraphQL form fields, and User-Agent synthesizer keys |

### `E2EEWireProfile` (`metagraph/e2ee`)

Pass `profile?: E2EEWireProfileOverride` to `createE2EEChannel({ profile })` or call `mergeE2EEProfile(override)`. Key defaults in `DEFAULT_E2EE_PROFILE`:

| Field | Neutral Default | Purpose |
| --- | --- | --- |
| `socketUrl`, `origin`, `registerOrigin`, `registerReferer` | `wss://realtime.example.invalid/ws/chat`, `https://*.example.invalid` | Noise WebSocket & registration origins |
| `icdcPath`, `registerPath`, `mediaUploadPathPrefix`, `defaultMediaHost` | `/v2/icdc_fetch`, `/v2/register`, `/chat-media/mms`, `upload.example.invalid` | Key registration & encrypted media endpoints |
| `serverDomain`, `serviceDomain`, `deviceListXmlns` | `chat.invalid`, `svc.chat.invalid`, `peer:devices` | JID domain suffixes & device discovery IQ namespace |
| `noisePattern`, `noisePrologue` | `Noise_XX_25519_AESGCM_SHA256\0\0\0\0`, `EX\x06\x03` | Noise handshake protocol identifier & prologue bytes |
| `mediaHkdfInfo.{image,video,audio,document}` | `'Example * Keys'` | Per-media HKDF-SHA256 info labels |
| `registration.{appId,userIdField,catTokenField,deviceIdField,appIdField,responseDeviceIdField}` | `'000000000000000'`, `user_id`, `auth_token`, `device_id`, `app_id`, `assigned_device_id` | Device registration POST body & response fields |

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
console.log(client.profile.origins.web);
```

---

[Prev: Getting Started](getting-started.md) &middot; [Next: Registry & Discovery](registry-and-discovery.md)
