# Error Handling

Every failure across transport, session bootstrap, manifest validation, response parsing, and upstream GraphQL frames is normalized into `MetaGraphError`.

---

## `MetaGraphError` Shape

```ts
class MetaGraphError extends Error {
  readonly category: MetaGraphErrorCategory;
  readonly code?: number;
  readonly subcode?: number;
  readonly httpStatus?: number;
  readonly traceId?: string;
  readonly operationKey?: string;
  readonly retryable: boolean;
  readonly preExecution: boolean;
  readonly details?: string;
}
```

### The `preExecution` Guarantee

- `preExecution: true` means the upstream server rejected the request **before executing** the operation (e.g. unknown `docId` or unknown variable) **and** returned zero non-null `data` values.
- `GraphExecutor` only attempts `fallbackDocIds` or `LiveDiscovery` self-healing when `preExecution === true`.
- Mutations that fail mid-flight or with partial data **never** replay automatically.

---

## 12-Category Error Matrix

| Category | Typical Trigger | `preExecution` | Built-in SDK Action | Caller Action |
| --- | --- | --- | --- | --- |
| `stale_operation` | `No query with id`, `PersistedQueryNotFound`, empty `{ payload: {} }` | `true` *(when zero non-null data)* | Tries up to `2` `fallbackDocIds`, then `1` `LiveDiscovery` cycle | Run `metagraph harvest` + `diff` if still failing |
| `schema_drift` | `Unknown argument`, `Cannot query field`, `missing_required_variable_value` | `true` *(when zero non-null data)* | Runs `1` `LiveDiscovery` cycle + `stripUnknownArguments` | Update manifest arguments/flags |
| `auth` | HTTP `401`, codes `102`, `190`, `463`, `467`, `1357001`, `1357004`, `OAuthException` | `false` | `1` single-flight `SessionStore` force-refresh + retry | Re-authenticate session cookies |
| `checkpoint` | Redirect to checkpoint URL, `<form action="...checkpoint">`, code `2136001` | `false` | Stops immediately (no retry) | Pause account and route to recovery flow |
| `rate_limit` | HTTP `429`, codes `368`, `1675004`, `3252001` | `false` | Stops immediately (no retry) | Back off at scheduler/queue level |
| `invalid_cursor` | Code `1675011` | `false` | Stops immediately | Reset pagination cursor to first page |
| `permission` | HTTP `403` (without checkpoint markers) or access-denied error | `false` | Stops immediately | Check actor role / target visibility |
| `network` | Socket/DNS/timeout codes or HTTP `502` / `503` / `504` | `false` | Auto-retries **`kind: 'query'` only** (jittered backoff) | Check proxy/connectivity; never blind-retry mutations |
| `parse` | Malformed JSON, unexpected HTML, forbidden incremental path | `false` | Stops immediately | Inspect `error.details` / upstream response format |
| `validation` | Unknown operation key, `expectedActorId` mismatch, invalid manifest | `false` | Fails before dispatch | Fix caller input, actor ID, or manifest |
| `aborted` | Caller `AbortSignal` triggered | `false` | Immediate isolated rejection | Ignore or propagate cancellation |
| `upstream` | Unclassified non-zero upstream error | `false` | Stops immediately | Log `code`, `subcode`, and `traceId` |

---

## Production Recovery Pattern

Use an exhaustive `switch` on `error.category` so every failure mode maps cleanly to an operational policy:

```ts
import { MetaGraphError, type MetaGraphClient } from 'metagraph';

type CallOutcome<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly action: 'reauth' | 'checkpoint' | 'backoff' | 'reset_cursor' | 'fail'; readonly error: MetaGraphError };

export async function runSafely<T>(
  client: MetaGraphClient,
  opKey: string,
  variables: Readonly<Record<string, unknown>>,
): Promise<CallOutcome<T>> {
  try {
    const res = await client.execute<T>(opKey, variables);
    return { ok: true, data: res.data };
  } catch (error: unknown) {
    if (!(error instanceof MetaGraphError)) throw error;
    switch (error.category) {
      case 'auth':
        return { ok: false, action: 'reauth', error };
      case 'checkpoint':
        return { ok: false, action: 'checkpoint', error };
      case 'rate_limit':
        return { ok: false, action: 'backoff', error };
      case 'invalid_cursor':
        return { ok: false, action: 'reset_cursor', error };
      case 'stale_operation':
      case 'schema_drift':
      case 'permission':
      case 'network':
      case 'parse':
      case 'validation':
      case 'aborted':
      case 'upstream':
        return { ok: false, action: 'fail', error };
    }
  }
}
```

---

## Handling Partial Data (`allowErrorFrames`)

Some GraphQL responses return usable `data` alongside non-fatal field-level `errors`. Pass `{ allowErrorFrames: true }` to inspect `result.raw.errors` without throwing:

```ts
const result = await client.execute<{ readonly edges?: readonly unknown[] }>(
  'feed.listItems',
  { count: 10 },
  { allowErrorFrames: true },
);

if (result.raw.errors.length > 0) {
  console.warn('Partial errors:', result.raw.errors.map((e) => e.message));
}
```

> [!NOTE]
> Even with `allowErrorFrames: true`, HTTP errors (`status >= 400`), HTML pages, malformed JSON, and checkpoint redirects still throw `MetaGraphError`.

---

## Standalone Response Parsing

You can invoke `parseWireResponse` and `extractByPaths` directly without `GraphExecutor` when testing custom transports or replaying fixtures:

```ts
import { extractByPaths, parseWireResponse } from 'metagraph';

const parsed = parseWireResponse(
  {
    status: 200,
    body: 'for (;;);{"data":{"viewer":{"actor":{"id":"1"}}}}',
  },
  { operationKey: 'account.viewerProfile' },
);

const actor = extractByPaths<{ readonly id: string }>(
  parsed.mergedData,
  ['data.viewer.actor', 'data.viewer'],
);
```

---

[Prev: Transports & Sessions](transport-and-sessions.md) &middot; [Next: API Reference](api-reference.md)
