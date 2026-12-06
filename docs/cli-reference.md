# CLI Reference (`metagraph`)

The bundled `metagraph` CLI is implemented purely on Node.js `node:util` `parseArgs` with **zero external CLI dependencies**.

```bash
# Installed in a project
pnpm exec metagraph <command> [options]
npx metagraph <command> [options]

# From a local build
node dist/cli/index.js <command> [options]
```

Pass `--help` for inline usage information.

---

## Commands

### `harvest`

Extract volatile operation metadata (`docId`, `friendlyName`, `kind`, scalar Relay provider flags, and top-level non-relay `argumentNames`) into a valid `OverrideDocument` (`schemaVersion: 1`).

```bash
metagraph harvest --har <file> [--base <registryDir>] --out <override.json>
metagraph harvest --bundle <dir> [--base <registryDir>] --out <override.json>
```

| Flag | Required | Description |
| --- | --- | --- |
| `--har <file>` | XOR `--bundle` | HAR 1.2 JSON file exported from browser DevTools |
| `--bundle <dir>` | XOR `--har` | Directory scanned recursively for `.js`, `.mjs`, and `.cjs` chunks |
| `--base <dir>` | No | Existing registry directory used to map `friendlyName` to canonical keys (channel-aware: `web`, `business`, `mobile`); unmatched entries emit `unmapped.<friendlyName>` |
| `--out <file>` | Yes | Output JSON path written atomically (`tmp -> rename`) |

**Safety Guarantees:**
- Strips cookies, `Authorization` headers, CSRF/LSD tokens, and arbitrary user variable values automatically.
- Rejects unsafe numeric JSON `docId`s (`> Number.MAX_SAFE_INTEGER`) to prevent silent precision loss.
- Rejects empty flag values (`--har ""`, `--base ""`), unknown flags, and passing both `--har` and `--bundle`.

---

### `diff`

Compare a candidate `OverrideDocument` against a base registry directory. Automatically resolves `flagPresets` (such as `relay.core`) before computing effective flag changes.

```bash
metagraph diff --base <registryDir> --candidate <override.json> [--json]
```

| Flag | Required | Description |
| --- | --- | --- |
| `--base <dir>` | Yes | Base registry directory (`presets/relay-flags.json`, `web/index.json`, optional `mobile/operations.json`) |
| `--candidate <file>` | Yes | Candidate override JSON from `harvest` or `registry.exportOverrides()` |
| `--json` | No | Emit machine-readable `ManifestDiffReport` JSON to stdout |

**Example `--json` Output (`ManifestDiffReport`):**

```json
{
  "changedDocIds": [
    {
      "key": "feed.listItems",
      "friendlyName": "FeedTimelinePaginationQuery",
      "before": "1000000000000010",
      "after": "1000000000000099"
    }
  ],
  "changedFlags": [
    {
      "key": "feed.listItems",
      "changes": [
        {
          "flag": "__relay_internal__pv__IsCompactLayoutrelayprovider",
          "before": false,
          "after": true
        }
      ]
    }
  ],
  "changedArgs": [
    {
      "key": "feed.listItems",
      "added": ["cursor"],
      "removed": []
    }
  ],
  "unmappedOperations": [],
  "unchangedCount": 4
}
```

---

### `validate`

Validate manifest structure (`schemaVersion: 1`), digits-only `docId` / `clientDocId`, duplicate operation keys across files, preset references, prototype-pollution keys, and same-channel `friendlyName` collisions.

```bash
metagraph validate <registryDir>
```

**Example Output:**

```text
Validated ./registry: 5 operations, 0 error(s), 0 warning(s)
```

---

## Exit Codes

| Code | Meaning |
| --- | --- |
| `0` | Success (`validate` passed with `0` errors; non-fatal warnings may still be printed) |
| `1` | Invalid flags, unknown command, I/O or JSON parse error, or `>= 1` validation error |

---

## Typical Manifest Update Workflow

```bash
# 1. Harvest fresh definitions from a browser DevTools HAR capture (redacted automatically)
metagraph harvest --har ./session.har --base ./my-registry --out ./candidate.json

# 2. Inspect exact docId, effective Relay flag, and argument diffs
metagraph diff --base ./my-registry --candidate ./candidate.json

# 3. Validate the registry before uploading overrides to your CDN
metagraph validate ./my-registry
```

---

[Prev: API Reference](api-reference.md) &middot; [Next: Architecture](architecture.md)
