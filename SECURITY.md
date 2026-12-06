# Security Policy

## Secure-by-Default Guarantees

MetaGraph enforces several defensive controls out of the box:

- **Strict TLS Verification:** Direct and proxied HTTPS agents enforce `rejectUnauthorized: true` by default. Disabling certificate checks requires explicit opt-in (`proxy.insecureTls: true`).
- **Mutation Non-Retry Safety:** Transient network retries (`HttpTransport`) apply strictly to read queries (`kind: 'query'`). Non-idempotent mutations never retry on network uncertainty, and schema/stale-query healing only triggers when the upstream response confirms pre-execution rejection with zero non-null `data`.
- **Anonymous Isolation:** Requests executed with `{ anonymous: true }` receive an empty `Cookie` header, disable `XMLHttpRequest.withCredentials`, and never expose authenticated session tokens stored in `SessionStore`. There is zero silent downgrade from authenticated to anonymous mode.
- **Prototype-Pollution Defense:** Dynamic object keys in incremental `@defer`/`@stream` response frames, manifest validators, payload merging, header merging, and harvested HAR outputs reject or skip `__proto__`, `constructor`, and `prototype`. Sparse incremental array indices are bounded (`<= 100_000`).
- **HAR Secret Redaction:** `metagraph harvest --har` extracts only structural `friendlyName`, validated digits-only `docId`, scalar Relay provider flags, and top-level non-relay argument names. Cookies, authorization headers, CSRF tokens, and arbitrary variable values are never written to disk.
- **No Obfuscated Browser Payloads:** All `PageDriver.evaluate` scripts are readable function expressions receiving runtime arguments via structured `args` arrays without string interpolation or base64 decoding.

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.1.x` | Yes |

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities or suspected secret exposure.

1. Use GitHub's private Security Advisory reporting feature on this repository (`Security` -> `Advisories` -> `Report a vulnerability`), if enabled.
2. Include a minimal reproduction, affected version, impact summary, and suggested remediation if available.
3. Never attach live cookies, access tokens, passwords, or unredacted HAR files to reports.

We aim to acknowledge reports within 72 hours and coordinate a fix before public disclosure.
