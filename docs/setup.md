# Kioku Platform & Repository Setup

Whenever platform settings change, update this document in the same PR. Record only secret **names** and purposes here—never secret values.

## Repository Settings

| Setting | Value |
|---|---|
| Hosting | GitHub, public repository, Apache-2.0 |
| Merge strategy | Squash only; default commit title from PR title and body from PR description; auto-delete head branches after merge |
| Auto-merge | Enabled (`scripts/pr.sh` uses `gh pr merge --auto`) |
| Actions token permissions | Read-only by default; `release.yml` and `edge.yml`'s `release` job request `contents: write`, and `images.yml` requests `packages: write` |

Ruleset for `main` (`gate` is the single required status check job in `ci.yml`):

```bash
gh api repos/{owner}/{repo}/rulesets -X POST --input - <<'JSON'
{"name":"main","target":"branch","enforcement":"active",
 "conditions":{"ref_name":{"include":["~DEFAULT_BRANCH"],"exclude":[]}},
 "rules":[{"type":"deletion"},{"type":"non_fast_forward"},
  {"type":"pull_request","parameters":{"required_approving_review_count":0,"dismiss_stale_reviews_on_push":false,
   "require_code_owner_review":false,"require_last_push_approval":false,"required_review_thread_resolution":false,
   "allowed_merge_methods":["squash"]}},
  {"type":"required_status_checks","parameters":{"strict_required_status_checks_policy":true,
   "required_status_checks":[{"context":"gate"}]}}]}
JSON
```

The `main` ruleset was created and activated on 2026-10-26. If the repository is ever switched back to private, GitHub Pro is required for rulesets to remain active; when inactive, `scripts/pr.sh` detects the absence of required checks and skips enabling auto-merge.

Protected release tags: ruleset `release-tags`, matching `refs/tags/v*`, blocking creation, update, deletion, and force-push except for repository admins (`RepositoryRole` 5), ensuring only maintainers can publish version tags:

```bash
gh api repos/{owner}/{repo}/rulesets -X POST --input - <<'JSON'
{"name":"release-tags","target":"tag","enforcement":"active",
 "conditions":{"ref_name":{"include":["refs/tags/v*"],"exclude":[]}},
 "bypass_actors":[{"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"always"}],
 "rules":[{"type":"creation"},{"type":"update"},{"type":"deletion"},{"type":"non_fast_forward"}]}
JSON
```

Merge options (one-time configuration):

```bash
gh api -X PATCH repos/{owner}/{repo} -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -F allow_auto_merge=true -F delete_branch_on_merge=true -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY
```

## Secrets & Variables

| Name | Scope | Purpose | Used By |
|---|---|---|---|
| `DOCKERHUB_USERNAME` | Repo secret (optional) | Docker Hub username for publishing `docker.io/lonelyman0108/*` images; pushes to Docker Hub only when paired with `DOCKERHUB_TOKEN`, otherwise GHCR only | `images.yml` (passed via `release.yml` and `edge.yml`) |
| `DOCKERHUB_TOKEN` | Repo secret (optional) | Docker Hub access token paired with `DOCKERHUB_USERNAME` (`Read & Write` for pushing images; `Read, Write, Delete` required to sync Docker Hub descriptions) | Same as above |

GHCR requires no extra secret—it uses the workflow `GITHUB_TOKEN` (`packages: write`). `release-page.sh` and `edge-release.sh` use `github.token` only.

## Runners

| Workflow | `runs-on` | Notes |
|---|---|---|
| `ci.yml` | `ubuntu-24.04` | Required status check `gate` |
| `release.yml` | `ubuntu-24.04` | Triggered on `v*` tag push; invokes `images.yml` after the gate passes |
| `edge.yml` | `ubuntu-24.04` (`release` job) | Triggered via `workflow_run` after `ci.yml` succeeds on `main`; invokes `images.yml` to publish `edge` and `sha-<short-sha>`, then runs `release` (`permissions: contents: write`, `scripts/ci/edge-release.sh`) to update the rolling `edge` Pre-release and `refs/tags/edge` |
| `images.yml` | `ubuntu-24.04`, `ubuntu-24.04-arm` | Reusable workflow only; builds `amd64` and `arm64` natively (free for public repos) and merges manifests on `ubuntu-24.04` |

## Deployment Registries

| Image | GHCR | Docker Hub |
|---|---|---|
| Server | `ghcr.io/lonelyman0108/kioku` | `docker.io/lonelyman0108/kioku` |
| Database | `ghcr.io/lonelyman0108/kioku-postgres` | `docker.io/lonelyman0108/kioku-postgres` |

- **GHCR package visibility:** After the first push of each package, switch visibility to Public in Package settings (packages default to private, which prevents unauthenticated pulls from `compose.yaml`). Package-to-repository linking relies on the `org.opencontainers.image.source` manifest annotation.
- **Docker Hub descriptions:** When `DOCKERHUB_USERNAME` and `DOCKERHUB_TOKEN` are configured, `images.yml` also runs `scripts/ci/dockerhub-description.sh` after publishing manifests to sync short descriptions and READMEs (`docker/README.md` and `docker/postgres/README.md`); syncing descriptions requires `DOCKERHUB_TOKEN` to have `Read, Write, Delete` permissions.
- **Compose files:** Root `compose.yaml` pulls published images (tag controlled by `KIOKU_TAG` in `.env`); `docker-compose.build.yml` builds locally from source.
- Registry namespaces are defined in `images.yml` (`GHCR`, `DOCKERHUB`) and `compose.yaml`.

## Local Credentials

| Source | Purpose |
|---|---|
| `gh auth login` session | Opening PRs and scheduling auto-merge via `scripts/pr.sh` |

## Local Test Environment

CI provisions its own test databases via scripts in `scripts/ci/`. When running the full integration suite locally, start the development PostgreSQL container first (it contains test data only, never real credentials):

| Purpose | Start Command | Environment Variable |
|---|---|---|
| Integration test database | `docker compose -f docker-compose.dev.yml up -d --build` | `KIOKU_TEST_DATABASE_URL=postgres://kioku:kioku@localhost:55432/kioku` (integration tests skip locally when unset; test runs wipe the database) |

## Rebuild Steps

1. Restore the repository from a backup or any clone and push to the new GitHub repository.
2. Apply the merge options and both rulesets (`main` and `release-tags`) documented above.
3. Clone locally, run `scripts/bootstrap.sh`, and verify with `scripts/check.sh`.

## Drill Log

No rebuild drills recorded yet. After running a recovery or repository rebuild drill, append a dated entry here (`YYYY-MM-DD` / scope / result).
