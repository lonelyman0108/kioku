# Kioku

Self-hosted long-term memory and managed credentials service for coding agents and personal assistants.

This image bundles the Kioku HTTP/MCP server and Web Console in a single container. Pair it with [`lonelyman0108/kioku-postgres`](https://hub.docker.com/r/lonelyman0108/kioku-postgres) (PostgreSQL 16 with `pgvector` and `zhparser`) for a complete two-container deployment.

- **Source & Docs:** https://github.com/lonelyman0108/kioku
- **Deploy & Operations:** https://github.com/lonelyman0108/kioku/blob/main/docs/deploy.md
- **CLI & Agent Plugins:** https://github.com/lonelyman0108/kioku-plugins
- **License:** Apache-2.0

## Highlights

- **Flat Short IDs & Bidirectional Links:** Every memory receives a globally unique Base30 ID (`m-xxxxxx`) with `[[m-xxxxxx]]` wiki-links and 1-hop recall expansion.
- **4D Presence Engine:** Scopes memories by `envs`, `realms`, `projects`, and `runtimes`, combining pgvector semantic search, `kioku_zh` BM25 full-text search, and scene affinity scoring.
- **Secrets Out of Context:** Decoupled AES-256-GCM envelope-encrypted credentials (with derived non-secret `uris`/`username` indexes and up to 32 named fields) discovered via MCP, injected into subprocesses by `kioku run`, or revealed on demand with strict audit logging.
- **Automatic Summaries & Review-First Organization:** Decoupled multi-provider model catalog, background session summaries, and scheduled organization sweeps reviewed before applying.
- **Trilingual Stack:** Full `en`, `zh-CN`, and `zh-TW` support across the Web Console, HTTP/MCP server, and CLI, with zero external font or icon requests.

## Quick Start

```bash
curl -fsSLO https://raw.githubusercontent.com/lonelyman0108/kioku/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/lonelyman0108/kioku/main/.env.example
# Fill in passwords and KIOKU_MASTER_KEY per comments in .env
docker compose up -d
```

To pull from Docker Hub instead of GHCR, remove the `ghcr.io/` prefixes in `compose.yaml`.

Open `http://127.0.0.1:18920`, enter the setup code printed in `docker compose logs kioku`, and create the administrator account.

## Tags & Platforms

Multi-arch images are published for `linux/amd64` and `linux/arm64` on both GHCR (`ghcr.io/lonelyman0108/kioku`) and Docker Hub (`docker.io/lonelyman0108/kioku`):

| Tag | Meaning |
|---|---|
| `latest` | Highest stable release |
| `X.Y.Z` | Pinned immutable release |
| `X.Y` | Latest stable patch within the `X.Y` minor series |
| `edge` | Latest CI-passing commit on `main` (rolling pre-release) |
| `sha-<short>` | Immutable commit build from `main` |
