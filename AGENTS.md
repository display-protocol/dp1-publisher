# AGENTS.md — DP-1 Publisher Repository Contract

Repository-level constraints and non-negotiable invariants for coding agents working on `dp1-publisher`.

## Repository overview

- **Project:** `dp1-publisher`
- **Purpose:** Vite + React + TypeScript SPA to compose DP-1 documents and publish them to a **DP-1 Feed** HTTP API using wallet-based (EIP-191) signing. This repo does **not** implement the feed server.
- **Stack:** React 18, Vite 6, TypeScript (strict via `tsc`), Vitest, TanStack Query, wagmi/viem, Tailwind/Radix UI.

## Non-negotiables

- Prefer replacing or deleting flawed code paths over preserving unclear or weak abstractions.
- Do not preserve legacy compatibility shims or transitional behavior unless explicitly requested.
- Prefer small, focused modules and predictable data flow (`components` → `lib` → HTTP/signing boundaries).
- Keep domain logic (merge helpers, URI rules, canonicalization assumptions) explicit and testable; isolate browser IO (wallet, `fetch`) at clear boundaries.
- For non-obvious logic, add comments that preserve future amendment context: intent, feed/DP-1 invariants, trade-offs, failure modes. Do not waste comments on obvious JSX or trivial assignments.

## Domain and security invariants

- **Publish preparation (`src/lib/preparePublish.ts`):** `wireBody === signedBytes` on create and replace alike (`wireBody` is derived from `signedBytes`, never built in parallel). Never allowlist or strip fields before signing (`*UnsignedPayloadForSigning` keeps every member; what cannot be published is refused by schema validation or the feed).
- **Foreign signatures & overwrite auth:** Discarding a foreign signature (`src/lib/priorSignatures.ts`, `src/hooks/useSignedImportGuard.ts`) requires deliberate user confirmation (`#/sign` defaults to publishing byte-for-byte as signed; `feed`-role signatures are dropped as receipts). Create-time auto-overwrite (`src/lib/overwriteAuth.ts`) authorizes strictly by prior **role signature** on the fetched feed document (`curator` for playlist/group, `publisher` for channel), never by authored `publisher.key` or `curators[]`.
- **Extension policy (`src/context/Dp1ExtensionsContext.tsx`):** Tri-state `extensionsState` (`on` / `off` / `unknown`): `unknown` fails closed before signing, and `off` refuses documents carrying extension fields rather than stripping them.
- **URI security split (`src/lib/api.ts`):** `validateItemSourceURI` accepts any absolute URI per DP-1 core (refusing `javascript:`, whitespace/control chars, and malformed `%` escapes); `validatePlaylistURI` checks the raw string for feed-fetchable `https://` URLs with no credentials or private/local hosts, with `http://` and private hosts allowed only under Vite dev server + `VITE_DEBUG_MODE=true`.
- **Deprecated indexer (`src/lib/indexer*`):** Kept unused until `ff-indexer-v2` is retired; no app code may import it (enforced by ESLint `no-restricted-imports`).
- **Feral File API CORS boundary:** Production calls `https://feralfile.com/api` directly (`publisher.feralfile.com` is allow-listed); `npm run dev` proxies `/ff-api` (`vite.config.ts`) and strips `Origin`.

## External API posture

- **Feed HTTP contract:** Normative shapes and semantics live in **[dp1-feed-v2](https://github.com/display-protocol/dp1-feed-v2)** ([OpenAPI](https://github.com/display-protocol/dp1-feed-v2/blob/main/api/openapi.yaml)). This app consumes a subset of endpoints; when client behavior changes, align types, error handling (`FeedAPIError`), and comments with that contract.
- **Out of scope:** Embedding `dp1-feed-v2` / PostgreSQL, OAuth/JWT, server-side draft persistence, or client-side registries of published documents (the feed's owner filters are the only source for Published lists).

## TypeScript / React engineering contract

- Follow ESLint (`eslint.config.js`), **`npm run lint`**, and strict TypeScript (`npm run build`).
- Favor explicit types at boundaries (`FeedAPIError`, feed JSON); avoid unjustified `any` and loose casts.
- Keep components orchestrating UX; delegate HTTP to `src/lib/api.ts`, signing/crypto to `src/lib/signing.ts` and related payload helpers, and vendor reads to `src/lib/vendors/`.
- React: hooks naming (`use*`); predictable effects/handlers for wallet + fetch flows; refetch authoritative documents via GET before replace merges.

## Verification

Before considering work complete:

```bash
npm run lint
npm run test
npm run build
```

Or run **`scripts/agent-helpers/post-implementation-checks`** from the repo root.

## Commit message format

Use [Conventional Commits](https://www.conventionalcommits.org/):

- `<type>(<optional-scope>): <description>`
- Types: `feat`, `fix`, `refactor`, `test`, `chore`, `docs`, `build`, `ci`, `perf`, `style`
- Use `!` for breaking changes.
