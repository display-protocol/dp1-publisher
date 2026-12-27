# DP-1 Publisher Dashboard

[![Tests](https://github.com/display-protocol/dp1-publisher/actions/workflows/test.yaml/badge.svg)](https://github.com/display-protocol/dp1-publisher/actions/workflows/test.yaml) [![Lint](https://github.com/display-protocol/dp1-publisher/actions/workflows/lint.yaml/badge.svg)](https://github.com/display-protocol/dp1-publisher/actions/workflows/lint.yaml) [![Codecov](https://codecov.io/gh/display-protocol/dp1-publisher/graph/badge.svg)](https://codecov.io/gh/display-protocol/dp1-publisher)

A browser SPA for composing, signing, and publishing DP-1 **playlists** and (when enabled) **channels** to a [DP-1 Feed](https://github.com/display-protocol/dp1) HTTP API using **Ethereum wallet EIP-191** signatures rather than API keys.

- **[DEVELOPMENT.md](DEVELOPMENT.md)** — `VITE_*` env vars, vendor series expand, and production deploy steps
- **[dp1-feed-v2 `api/openapi.yaml`](https://github.com/display-protocol/dp1-feed-v2/blob/main/api/openapi.yaml)** — Authoritative HTTP API contract

## Features

- **Wallet signing (Ethereum mainnet):** injected wallets or optional WalletConnect via wagmi/viem; EIP-191 `personal_sign` (`did:pkh:eip155:1:<address>`) using `dp1-js` (see [`src/lib/signing.ts`](src/lib/signing.ts) and [`src/lib/preparePublish.ts`](src/lib/preparePublish.ts))
- **Playlists & channels:** form or JSON workflows; channels and playlist-extension fields follow `GET /api/v1` `extensionsEnabled` unless overridden by `VITE_DP1_EXTENSIONS_ENABLED`
- **Replace updates:** Published view queries the feed by connected wallet (`?curator=` / `?publisher=`); edits refetch authoritative documents via `GET` before merge and re-sign. On core-only feeds (extensions off), playlists omit `curators` so open one by feed URL, ID, or slug from Published
- **Client-side slugs:** playlist and channel forms default `slug` client-side from the title and ID (editable before signing); `dp1-feed-v2` does not derive slugs

## Getting Started

Requires **Node.js 22.10+**, **npm**, an Ethereum wallet, and a reachable DP-1 Feed.

```bash
npm install
cp .env.example .env
npm run dev      # http://localhost:5173
npm run build    # production bundle to dist/
npm run preview  # serve dist/ locally
```

### Docker

Multi-stage image (Node builds static assets → nginx serves `dist/`). `VITE_*` values are embedded at **build time**:

```bash
docker build -t dp1-publisher \
  --build-arg VITE_FEED_BASE_URL=https://feed.example.com \
  --build-arg VITE_WALLETCONNECT_PROJECT_ID=your_walletconnect_project_id \
  --build-arg VITE_DP1_EXTENSIONS_ENABLED=true \
  .
docker run --rm -p 8080:80 dp1-publisher
```

## Feed Endpoints & Security

Creates use `POST /api/v1/playlists` and `POST /api/v1/channels`; updates use `PUT .../{id}` with a `{ document, authorization }` signed-intent envelope; reads use `GET`. Feed calls live in [`src/lib/api.ts`](src/lib/api.ts).

- **No API keys:** mutating requests are authorized solely by wallet signatures.
- **Playlist item sources:** any absolute URI per DP-1 core (`format: uri`); `javascript:` is refused.
- **Channel playlist URIs** (fetched by the feed): `https:` only in production, no credentials, private/local hosts blocked; `VITE_DEBUG_MODE=true` (Vite dev server only) allows `http:` and private hosts for local feeds.

## License

See [LICENSE](LICENSE).
