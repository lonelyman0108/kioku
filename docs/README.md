# Documentation Index

## User-Facing Documentation (English Default)

| Document | Description |
|---|---|
| [../README.md](../README.md) | Project overview, core capabilities, quick start, client integration, and development (English default) |
| [../README.zh-CN.md](../README.zh-CN.md) | Project overview & quick start in Simplified Chinese (简体中文) |
| [../README.zh-TW.md](../README.zh-TW.md) | Project overview & quick start in Traditional Chinese (繁體中文) |
| [deploy.md](deploy.md) | Deployment & operations: Docker images, source builds, reverse proxy, database & PgBouncer, language (`KIOKU_LOCALE`), models, backup/migration, upgrades & rollbacks, master key rotation, configuration reference |
| [SETUP.md](SETUP.md) | Repository & GitHub platform configuration, secrets, runners, container registries, local test database, and rebuild steps |

## Internal Architecture, Plans & Contributor Docs (in Chinese)

> Note: Internal design specifications, Architecture Decision Records (ADRs), working plans, and contributor/agent guidelines are authored in Simplified Chinese.

| Document | Description |
|---|---|
| [design.md](design.md) | System architecture & design specification: 12 flat tables, Presence Engine, managed credentials, integration protocols, and UI copy rules *(in Chinese)* |
| [plans/PLAN.md](plans/PLAN.md) | Plan template: copy and rename for a new workstream, tracking progress across its lifecycle *(in Chinese)* |
| [adr/0000-template.md](adr/0000-template.md) | ADR template for long-term architectural decisions, kept within one screen *(in Chinese)* |

## Source of Truth by Question

| Question | Source of Truth |
|---|---|
| What is Kioku and how do I run it? | [`README.md`](../README.md) ([简体中文](../README.zh-CN.md) · [繁體中文](../README.zh-TW.md)) |
| How do I deploy, configure, back up, upgrade, or rotate keys? | [`docs/deploy.md`](deploy.md) |
| How are GitHub settings, secrets, runners, and registries configured? | [`docs/SETUP.md`](SETUP.md) |
| How do humans commit, open PRs, and cut releases? | [`CONTRIBUTING.md`](../CONTRIBUTING.md) *(in Chinese)* |
| How do agents work in this repo, and what are the guardrails and pitfalls? | [`AGENTS.md`](../AGENTS.md) (`CLAUDE.md` only references it) *(in Chinese)* |
| What is the overall system design? | [`docs/design.md`](design.md) *(in Chinese)* |
| Why was a long-term architectural decision made? | `docs/adr/NNNN-*.md` *(in Chinese)* |
| What are the active plans and current progress? | `docs/plans/<topic>.md` *(in Chinese)* |
| What changed in each release? | [`CHANGELOG.md`](../CHANGELOG.md) & GitHub Releases |

Completed or superseded documents are moved to `docs/archive/` with `git mv`, noting the archive date and reason on the first line.
