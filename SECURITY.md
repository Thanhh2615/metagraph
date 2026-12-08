# Security Policy

## Secure-by-Default Guarantees

MetaGraph enforces several defensive controls out of the box:

- **Strict TLS Verification:** Direct and proxied HTTPS agents enforce `rejectUnauthorized: true` by default (`rejectUnauthorized: true`, strict HTTPS-only/credential-free proxy checks). Disabling certificate checks requires explicit opt-in (`proxy.insecureTls: true`).
- **Mutation Non-Retry Safety:** Transient network retries (`HttpTransport`, `MobileHttpClient`) apply strictly to read queries or explicitly idempotent reads. Non-idempotent mutations (`retryPolicy: 'never'`) never replay on network uncertainty, and `LiveDiscovery` self-healing only triggers when the upstream response confirms pre-execution rejection with zero non-null `data`.
- **Anonymous Isolation:** Requests executed with `{ anonymous: true }` receive an empty `Cookie` header, disable `XMLHttpRequest.withCredentials`, and never expose authenticated session tokens stored in `SessionStore`. There is zero silent downgrade from authenticated to anonymous mode.
- **Mobile Stop Latch & First-Party OAuth Gating:** `MobileHttpClient` enforces a ranked per-client stop latch (`auth < http_refusal < rate_limit`), resets guards atomically via SHA-256 token digests on `setAccessToken`, and attaches `Authorization: OAuth` headers **only** to configured first-party origins.
- **E2EE Encrypt-then-MAC & Key Storage Hygiene:** Encrypted media (`encryptE2EEMedia` / `decryptE2EEMedia`) expands keys via HKDF-SHA256 and verifies 10-byte HMAC-SHA256 tags with `crypto.timingSafeEqual` **before** AES-256-CBC decryption. `NoiseCipher.decrypt` advances its monotonic nonce counter only after GCM tag verification succeeds, and `DeviceKeyStore` writes state atomically with `0o600` (`wx` + `renameSync`).
- **Local Media, SSRF & Traversal Guards:** Media uploads validate canonical paths, ancestor symlinks, file size caps, and `dev/ino/mtime/sha256` before upload/cleanup; recovery URLs restrict schemes (`http:`/`https:`) and origins to `profile.origins.{web,mobileWeb}`; asset/entity IDs reject path/query injection; and RTMP FFmpeg logs strip stream keys via `redactRtmpUrl`.
- **Prototype-Pollution & Parser Bounds:** Dynamic object keys in incremental `@defer`/`@stream` frames, binary XML decoders, manifest validators, payload merging, header merging, and harvested HAR outputs reject or skip `__proto__`, `constructor`, and `prototype`. Recursive XML nodes (`maxDepth`) and sparse array indices (`<= 100_000`) are strictly bounded.
- **HAR Secret Redaction:** `metagraph harvest --har` extracts only structural `friendlyName`, validated digits-only `docId`, scalar Relay provider flags, and top-level non-relay argument names. Cookies, authorization headers, CSRF tokens, and arbitrary variable values are never written to disk.
- **No Obfuscated Browser Payloads:** All `PageDriver.evaluate` scripts are readable function expressions receiving runtime arguments via structured `args` arrays without string interpolation or base64 decoding.

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.3.x` | Yes |
| `0.2.x` | Security fixes only |
| `0.1.x` | No |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities or suspected secret exposure.

1. Use GitHub's private Security Advisory reporting feature on this repository (`Security` -> `Advisories` -> `Report a vulnerability`), if enabled.
2. Include a minimal reproduction, affected version, impact summary, and suggested remediation if available.
3. Never attach live cookies, access tokens, passwords, device keys, or unredacted HAR files to reports.

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
