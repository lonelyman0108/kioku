# Kioku PostgreSQL

PostgreSQL 16 with [`pgvector`](https://github.com/pgvector/pgvector) and [`zhparser`](https://github.com/amutu/zhparser) (SCWS Chinese full-text segmentation) preinstalled for [Kioku](https://github.com/lonelyman0108/kioku).

- **Source & Docs:** https://github.com/lonelyman0108/kioku
- **Deploy & Operations:** https://github.com/lonelyman0108/kioku/blob/main/docs/deploy.md
- **Server Image:** https://hub.docker.com/r/lonelyman0108/kioku
- **License:** Apache-2.0

## What Is Included

- Base image: `pgvector/pgvector:0.8.7-pg16`
- Compiled `scws` + `zhparser` extensions
- First-boot initialization script creating the `kioku` role and database and enabling the `vector` and `zhparser` extensions (the `kioku_zh` text search configuration is created by Kioku server on first migration)

## Usage

This image is designed to run alongside `lonelyman0108/kioku` using the official [`compose.yaml`](https://github.com/lonelyman0108/kioku/blob/main/compose.yaml):

```bash
curl -fsSLO https://raw.githubusercontent.com/lonelyman0108/kioku/main/compose.yaml
curl -fsSL -o .env https://raw.githubusercontent.com/lonelyman0108/kioku/main/.env.example
docker compose up -d
```

Required environment variables on first initialization:

- `POSTGRES_PASSWORD`: Superuser (`postgres`) password
- `KIOKU_DB_PASSWORD`: Application (`kioku`) role password

## Tags & Platforms

Multi-arch images are published for `linux/amd64` and `linux/arm64` on both GHCR (`ghcr.io/lonelyman0108/kioku-postgres`) and Docker Hub (`docker.io/lonelyman0108/kioku-postgres`):

| Tag | Meaning |
|---|---|
| `latest` | Highest stable release |
| `X.Y.Z` | Pinned immutable release |
| `X.Y` | Latest stable patch within the `X.Y` minor series |
| `edge` | Latest CI-passing commit on `main` (rolling pre-release) |
| `sha-<short>` | Immutable commit build from `main` |
