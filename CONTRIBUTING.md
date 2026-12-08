# Contributing to MetaGraph

Thank you for your interest in contributing to MetaGraph. This codebase prioritizes clarity, deep modular boundaries, and minimal dependencies over speculative abstractions.

## Prerequisites

- Node.js `>= 20.0.0`
- `pnpm`

## Local Setup

```bash
git clone https://github.com/Thanhh2615/metagraph.git
cd metagraph
pnpm install
```

## Development Workflow

Follow strict test-driven development (TDD) for behavioral changes:

1. Write a focused failing test under `test/` using fake transport/page adapters (never hit live external hosts in unit tests).
2. Implement the minimal, cleanest change under `src/`.
3. Run the full verification suite before opening a pull request:

```bash
pnpm run typecheck
pnpm run lint
pnpm test
pnpm run build
node dist/cli/index.js validate ./registry
```

## Engineering Standards

- **File size budget:** Keep files under `src/` around `~500` LOC (soft guideline) and strictly `<= 550` LOC (enforced by `test/core/package-hygiene.test.ts`).
- **Function clarity:** Prefer cohesive functions with max nesting depth `4` (`eslint.config.js`) and guard clauses at the top of each function.
- **Strict TypeScript:** Zero `any`, zero `!` non-null assertions, and zero blind `as X` casts. Respect `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`.
- **Logging hygiene:** Never use `console.log` in library modules (`src/api/`, `src/client.ts`, `src/core/`, `src/registry/`, `src/domains/`, `src/mobile/`, `src/e2ee/`, `src/index.ts`). Emit structured English logs through the injected `Logger` interface without emojis.
- **Dependency discipline:** Keep runtime `dependencies` strictly to the approved minimal set unless discussed and approved first.
- **No proprietary endpoints or secrets:** Keep all committed manifests, fixtures, and `DEFAULT_WIRE_PROFILE` defaults strictly generic and synthetic. Never commit real session cookies, tokens, credentials, or private HAR captures.
- **Commit style:** Follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `docs:`, `test:`, `chore:`).

## Pull Request Checklist

- [ ] Tests cover both happy paths and failure/edge cases.
- [ ] `pnpm run typecheck`, `pnpm run lint`, `pnpm test`, and `pnpm run build` all pass with zero errors/warnings.
- [ ] New or changed public options are documented in `README.md` or `docs/`.
- [ ] No stray temporary files, credentials, or lockfile conflicts are included.
