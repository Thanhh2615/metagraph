# Mobile & E2EE Subpaths (`metagraph/mobile`, `metagraph/e2ee`)

MetaGraph ships two opt-in subpaths alongside the main web SDK:

- **`metagraph/mobile`** — Headless mobile GraphQL/REST transport, RSA+AES password encryption, lazy device-catalog UA synthesis, stop-latched error protection, and TOCTOU-verified media uploads (`createMobileClient`).
- **`metagraph/e2ee`** — Encrypted peer messaging over `Noise_XX_25519_AESGCM_SHA256`, tokenized binary XML nodes, protobuf application payloads, Encrypt-then-MAC media transfer, and atomic `0o600` device state (`createE2EEChannel`).

**Contents:** [Optional Peer Dependencies](#optional-peer-dependencies) &middot; [Mobile Client (`metagraph/mobile`)](#1-mobile-client-metagraphmobile) &middot; [E2EE Messaging (`metagraph/e2ee`)](#2-e2ee-messaging-metagraphe2ee)

---

## Optional Peer Dependencies

Optional heavy dependencies are **never** bundled into `dist/` or installed automatically by `metagraph`. Both `metagraph` core web features and `metagraph/mobile` run with zero optional peers installed. Install peers only for the runtime adapters you invoke:

| Feature / Subpath | Optional Peers | Default Behavior if Absent |
| --- | --- | --- |
| `metagraph/e2ee` (`E2EESocket`, `E2EEChannel`) | `ws`, `libsignal` | Lazy runtime `import(specifier)` throws `MetaGraphError('validation')` unless `webSocketFactory` and `signalBackend` are injected |
| `client.livestream` / `livestream.startRtmpStream` | `fluent-ffmpeg`, `ffmpeg-static` | Lazy runtime `import(specifier)` throws `MetaGraphError('validation')` unless `ffmpegFactory` or `loadPeers` is injected |

```bash
# Install E2EE peers when running live E2EE sockets and Signal sessions
pnpm add ws libsignal

# Install RTMP peers only when streaming live video via FFmpeg
pnpm add fluent-ffmpeg ffmpeg-static
```

---

## 1. Mobile Client (`metagraph/mobile`)

### Wire Isolation & Device Catalogs

- **`MobileWireProfile` (`DEFAULT_MOBILE_PROFILE`, `mergeMobileProfile`):** Isolates mobile endpoints (`*.example.invalid`), app credentials, screen action keys, headers (`X-Client-*`), form keys, and UA tokens cleanly outside source control.
- **Zero-byte catalog footprint (`loadDeviceCatalog`):** Hardware profiles are loaded lazily from an external JSON array (for example, `registry/mobile/device-profiles.json`) with `{ countrySimBrands, brand, model }` entries and combined via `pickRandomDevice` + `generateMobileUserAgent`.
- **Operation resolution (`resolveMobileOperation`):** Resolves `clientDocId` / `docId` / `callerClass` from a `MobileOperationLookup` (such as `OperationRegistry`) loaded with `registry/mobile/operations.json`, falling back to neutral defaults.

### Security & Transport Controls

- **Pure `node:crypto` password envelopes:** `encryptMobilePasswordV1` and `encryptMobilePasswordV2` generate a random 32-byte AES-256-GCM key + 12-byte IV, bind `timestamp` as AAD (`16`-byte tag), RSA-PKCS1-encrypt the session key against the fetched server key, zeroize the plaintext AES key in `finally`, and emit the binary envelope parsed by `parseMobilePasswordEnvelope`.
- **Ranked per-client stop latch:** `MobileHttpClient` latches failures on first-party origins strictly by rank (`auth: 1 < http_refusal: 2 < rate_limit: 3`), aborting stale in-flight sessions. Calling `setAccessToken(...)` rotates a SHA-256 token digest epoch so prior guards (`captureSessionGuard`) fail safely without cross-session leakage.
- **First-party OAuth header guard:** `Authorization: OAuth <token>` is attached automatically **only** for origins registered in the active `MobileWireProfile`, preventing token exfiltration to third-party destinations.
- **Login & verified media safety:** Supports screen-action logins (`loginScreenFlow` with local `generateTotp` 2FA), REST logins (`loginRestFlow` honoring valid HTTP `406` two-factor challenges), `sendFriendRequest` (`retryPolicy: 'never'`), symlink/TOCTOU/SHA-256 media validation (`captureSafeMediaFile`), 3-phase resumable video uploads (`uploadVideoComplete`), and verified post-publish cleanup (`cleanupVerifiedMedia`).

### Usage Example (`metagraph/mobile`)

```ts
import { OperationRegistry } from 'metagraph';
import {
  createMobileClient,
  DEFAULT_MOBILE_PROFILE,
  encryptMobilePasswordV2,
  generateMobileUserAgent,
  loadDeviceCatalog,
  mergeMobileProfile,
  pickRandomDevice,
} from 'metagraph/mobile';

const devices = await loadDeviceCatalog('./registry/mobile/device-profiles.json');
const device = pickRandomDevice(devices);
const profile = mergeMobileProfile({
  origins: { graph: 'https://mobile-graph.your-host.example' },
});
const userAgent = generateMobileUserAgent(device, profile, 'en_US', { carrier: 'ExampleCarrier' });

const registry = await OperationRegistry.create({ bundledDir: './registry' });
const mobile = createMobileClient({
  userAgent,
  registry,
  profile,
});

const key = await mobile.auth.fetchPasswordKey();
const encrypted = encryptMobilePasswordV2({
  publicKey: key.publicKey,
  keyId: key.keyId,
  password: 'example-secret-password',
});

const login = await mobile.auth.loginRestFlow({
  uid: '10001',
  password: 'example-secret-password',
  twoFactorSecret: 'JBSWY3DPEHPK3PXP',
});
console.log(encrypted.length, login.success, mobile.getStopState(), DEFAULT_MOBILE_PROFILE.appId);
```

---

## 2. E2EE Messaging (`metagraph/e2ee`)

### Protocol & Wire Isolation

- **`E2EEWireProfile` (`DEFAULT_E2EE_PROFILE`, `mergeE2EEProfile`):** Isolates `socketUrl`, `origin`, `registerOrigin`, ICDC/registration paths, media hosts, JID `serverDomain` (`chat.invalid`) & `serviceDomain` (`svc.chat.invalid`), `noisePattern`, `noisePrologue`, and HKDF info strings.
- **Token dictionary (`loadTokenDictionary`, `DEFAULT_TOKEN_DICTIONARY`):** Loads binary XML token tables (`singleByte` `0..235`, `doubleByte` `4 x 256`) at runtime from external JSON without embedding vendor vocabularies in the library bundle.

### Cryptography, Persistence & Delivery

- **Noise XX transport (`NoiseHandshake`, `NoiseCipher`, `E2EESocket`):** Pure `node:crypto` X25519 keypairs (rejecting low-order all-zero public keys), `Noise_XX_25519_AESGCM_SHA256` handshake with 3-byte big-endian length framing (`NoiseFrameReader`), `00 00 00` unref'd keepalives, and monotonic `bigint` counters that advance **strictly after** GCM authentication succeeds (`Noise §5.1`).
- **Encrypt-then-MAC media (`encryptE2EEMedia`, `decryptE2EEMedia`):** Expands a 32-byte key via HKDF-SHA256 into `112` bytes (`iv:16`, `cipherKey:32`, `macKey:32`), encrypts via AES-256-CBC, appends a `10`-byte HMAC-SHA256 MAC verified with `crypto.timingSafeEqual` **before** decryption, and validates HTTPS target hosts in `uploadEncryptedMedia`.
- **Atomic key persistence & bounded retries:** `DeviceKeyStore` stores Signal identity/prekey/session state atomically with `0o600` (`wx` temp + `renameSync`) and enforces device IDs in `0..65_535`. `RetryJournal` bounds unconfirmed fanout retries (`30` min TTL, `100` entries, `4 MiB` total).

### Usage Example (`metagraph/e2ee`)

```ts
import { createE2EEChannel, encryptE2EEMedia, loadTokenDictionary } from 'metagraph/e2ee';

const tokenDict = loadTokenDictionary('./private-token-dict.json');
const channel = createE2EEChannel({
  tokenDict,
  profile: {
    socketUrl: 'wss://realtime.your-host.example/ws/chat',
    origin: 'https://your-host.example',
    registerOrigin: 'https://reg-e2ee.your-host.example',
  },
});

const selfJid = await channel.connect({
  userId: '10001',
  catToken: 'auth-token-value',
  deviceStorePath: './state/e2ee-device.json',
});

const textReceipt = await channel.sendText('20002', 'Hello over E2EE');
const mediaReceipt = await channel.sendMedia('20002', Buffer.from('hello'), 'note.txt', {
  caption: 'Encrypted attachment',
});

// Standalone media encryption helper
const sealed = encryptE2EEMedia(Buffer.from('payload'), 'image');
console.log(selfJid, textReceipt.coverage, mediaReceipt.submission, sealed.fileEncSHA256.length);

await channel.disconnect();
```

---

[Back to Documentation Index](README.md) &middot; [Wire Profile](wire-profile.md) &middot; [API Reference](api-reference.md)
