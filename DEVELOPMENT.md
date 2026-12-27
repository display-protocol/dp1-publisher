# DEVELOPMENT.md

Contributor and deployment notes for **dp1-publisher**.

## Prerequisites & Bootstrap

- **Node.js** 22.10+ and **npm**
- Ethereum wallet (injected wallet on localhost or WalletConnect)

```bash
npm install
cp .env.example .env
```

`VITE_*` variables are embedded at **build time** (not runtime env for static nginx):

| Variable | Purpose |
| -------- | ------- |
| `VITE_FEED_BASE_URL` | Feed API origin (`https://…`), no trailing slash |
| `VITE_DP1_EXTENSIONS_ENABLED` | Optional `true` / `false`; when unset, probe `GET /api/v1` |
| `VITE_WALLETCONNECT_PROJECT_ID` | Optional; omit to use injected wallet only |
| `VITE_DEBUG_MODE` | Vite dev server only (`true`): relax channel playlist URI schemes for local feeds |
| `VITE_FERALFILE_API_BASE_URL` | Optional Feral File API base for series expand — see [Series expand](#series-expand-vendor-apis) |
| `VITE_IPFS_GATEWAY_BASE_URL` | Optional IPFS gateway (`…/ipfs`) for objkt media; default `https://ipfs.raribleuserdata.com/ipfs` |

URI rules and dev-only relaxations live in [`src/lib/api.ts`](src/lib/api.ts) (`validatePlaylistURI` / `isDebugMode`).

## Series expand (vendor APIs)

The **Load from series** panel reads releases directly from three vendor APIs: Feral File, Art Blocks, and objkt (`src/lib/vendors/`). There is no indexer dependency at runtime; the deprecated `ff-indexer-v2` client under `src/lib/indexer*` is unused, so `VITE_INDEXER_BASE_URL` has no effect.

Art Blocks and objkt allow any origin, so they work from `npm run dev` unchanged. Feral File refuses the `localhost` origin with `403`, so the Vite dev server proxies `/ff-api` to `https://feralfile.com/api` and strips the `Origin` header (`vite.config.ts`). With `VITE_FERALFILE_API_BASE_URL` unset, dev builds use the proxy and production builds call `https://feralfile.com/api`, which allow-lists `publisher.feralfile.com`.

Releases worth checking after a change:

| Vendor | Slug | Expect |
| ------ | ---- | ------ |
| Feral File | `most-valuable-painting-hng` | 512 mints, 6 artwork pages, not capped |
| Feral File | `data-pilgrims-01-769` | 10 mints |
| Art Blocks | `fidenza-by-tyler-hobbs` | 999 mints, titles `Fidenza #0…`, checksummed contract |
| objkt | `KT1XR4XgBJ2RZz1vW22q6EKdSNgYbmaaWr5z` | 45 mints in numeric order |
| objkt | `KT1RJ6PbjHpwc3M5rw5s2Nbmefwbuwbdxton` | refused: shared (hic et nunc) contract |

## Working with a local feed

Point `.env` at a local [dp1-feed-v2](https://github.com/display-protocol/dp1-feed-v2) instance (e.g. `VITE_FEED_BASE_URL=http://localhost:8787`) and ensure CORS allows the dev origin. If `GET /api/v1` is unreachable, the extensions probe fails closed (`unknown` state) until reachable. Authoritative HTTP contract: [`api/openapi.yaml`](https://github.com/display-protocol/dp1-feed-v2/blob/main/api/openapi.yaml).

## Deploying to publisher.feralfile.com

Three steps, two repos. Nothing deploys automatically on merge — a merged `main` is **not** live until all three happen.

1. **Build the image** (this repo): run `build.yaml` via *Actions → Build → Run workflow*, or `gh workflow run build.yaml -f tag=<suffix>`. The run's *Output image tag* step prints `dp1-publisher-<suffix>@sha256:<digest>` (a 12-char SHA when no suffix is given). Build args embed `VITE_FEED_BASE_URL` (default `https://feed.feralfile.com`), `VITE_DP1_EXTENSIONS_ENABLED`, and `VITE_WALLETCONNECT_PROJECT_ID` (repo secret) and push to DOCR (`DIGITALOCEAN_DOCR_TOKEN`).
2. **Pin the tag and digest** (`feral-file/ff-deploy`, private): set `<tag>@sha256:<digest>` in `ansible/app_defaults/dp1_publisher/config.yml` (`dp1_publisher_image`) and push to `main`.
3. **Deploy**: run ff-deploy's **“Deploy prod-01 — Feed, Publisher, Feral File, Indexer”** workflow (`deploy-feed-feral-file-indexer.yml`) from a branch containing latest `main`.

Verify: `curl -s https://publisher.feralfile.com/` serves, and the bundle hash in the page's `<script src>` changed. For signing-path changes, publish a small playlist end-to-end through `#/sign` before announcing the deploy — unit tests cannot catch deploy-config problems (env vars, feed URL, WalletConnect project id).

## Further reading

- [README.md](README.md) — overview, Docker build args, usage
- [AGENTS.md](AGENTS.md) — repository contract and domain invariants
- [`scripts/agent-helpers/post-implementation-checks`](scripts/agent-helpers/post-implementation-checks) — local gate matching CI (`npm run lint`, `npm run build`)
