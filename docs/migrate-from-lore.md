<p align="right">English | <a href="zh-CN/migrate-from-lore.md">简体中文</a> | <a href="zh-TW/migrate-from-lore.md">繁體中文</a></p>

# Migrating from Lore

This guide walks through migrating an existing [Lore](https://github.com/FFatTiger/lore) instance (`lore-backup-v1` export format) to Kioku—importing memories safely without overwriting existing data, reviewing field mappings and plaintext secrets, running post-import cleanup, and switching local coding-agent clients over from Lore to Kioku.

## Prerequisites & Preparation

1. **Deploy and initialize Kioku:** Start a fresh Kioku instance and create the administrator account following [Deployment & Operations](deploy.md). Set `KIOKU_MASTER_KEY` in `.env` if you plan to store upstream model API keys or move plaintext secrets out of Lore memories into Kioku's managed **Credentials**.
2. **Decide on model bindings (optional before import):**
   - Configuring a 1024-dim embedding model lets Kioku automatically enqueue vector backfill as soon as Lore memories are imported.
   - If you prefer Lore's lower background LLM footprint (no per-turn session summary extraction), configure your embedding and **Deep Organize** models as needed, then open **Settings › Routing** and set **Fast Tasks** to **Custom** with **Disabled** (and turn off scheduled `Tidy` under **Settings › Schedules**). You can also leave chat models unconfigured entirely—boot loading, hybrid/BM25 recall, manual editing, version history, and zero-model **Hygiene check** all work without a chat model.
3. **Keep Lore intact until cutover finishes:** Leave Lore running (or download a backup JSON first) until you have verified the imported memories and new agent sessions.

## Step 1: Import Memories from Lore

Open the Kioku Web Console and go to **Settings › Backup & Migration** → **Import Data** → select **External · Lore**.

Imports always run in **two steps (Preview → Apply)** and **never overwrite existing memories**. Choose one of two input methods:

### Option A: Upload Export File

Recommended when Lore runs over plain HTTP on a remote host, sits behind an authentication gateway, or is already offline.

1. Export a JSON backup (`lore-backup-v1`) from Lore.
2. Select **Upload export file** and drop or pick the `.json` file.
3. Click **Preview import**.

Before anything leaves your browser, the console trims the file down to the five memory tables Kioku reads (`nodes`, `memories`, `edges`, `paths`, `glossary_keywords`) and strips `content` from deprecated rows. Lore's `app_settings` (which may hold upstream API keys) and recall logs are never uploaded. The trimmed upload limit is **32 MiB** (up to 200,000 rows per table).

### Option B: Fetch from URL

Recommended when Kioku can reach Lore directly over HTTPS or a private/local network.

1. Select **Fetch from URL**.
2. Enter Lore's base URL—for example `https://lore.example.com` or `http://127.0.0.1:18901` (do not include query strings, fragments, or Basic Auth credentials in the URL).
3. Enter Lore's **API Token** (leave blank if Lore authentication is disabled). The token is used for that single fetch only and is never stored or logged.
4. Click **Preview import**.

The Kioku server fetches `GET <base-url>/api/backup?action=export` directly without following redirects (120-second timeout, **128 MiB** limit). If you enter a plain `http://` URL on a non-local host, the console warns that the API Token would travel in cleartext—switch to HTTPS or use **Upload export file** instead.

## Step 2: Review Mapping, Conflicts & Warnings

### How Lore Data Maps to Kioku

| Lore Field / Concept | Kioku Result | Notes |
|---|---|---|
| Active memory (`deprecated = false`) | Formal memory (`kind = 'entry'`) | Uses the latest non-deprecated version per node; deprecated rows, empty content, and bodies over 100,000 characters are skipped with a reason in preview |
| First `# H1` heading or final URI segment | `title` | Duplicate leading `# H1` and legacy inline glossary lines are stripped from `content` |
| `edge.priority <= 0` | `bootMode = 'full'` | Expanded in the full boot budget on session start |
| `edge.priority === 1` | `bootMode = 'index'` | Listed in the separate boot catalog slot |
| `edge.priority >= 2` | `bootMode = 'none'` | Recalled on demand |
| `core://agent/<runtime>` | `runtimes` + `topics` | Valid client slugs (excluding `generic` and `mcp`) map to `runtimes`; `agent` and remaining segments map to `topics` |
| `project://<repo>/...` or `projects://<repo>/...` | `projects` + `topics` | Normalized repository slug maps to `projects`; remaining segments map to `topics` |
| Other domains and path segments | `topics` | Up to 5 normalized topic tags per memory |
| `glossary_keywords` | Not imported | Validated for backup compatibility, but intentionally omitted from `topics` (Kioku uses vector + `kioku_zh` BM25F + scene tags) |
| `edge.disclosure` | `disclosure` | Truncated to 500 characters |
| Internal Lore URIs (`core://...`, `project://...`) & `[[slug]]` links | `[[m-xxxxxx]]` wiki links | Rewritten automatically outside code blocks in a second pass after short IDs are allocated |
| `node.created_at` & latest memory `created_at` | `createdAt` & `updatedAt` | Original timestamps are preserved |
| Device environment / realm | `envs = []`, `realms = []` | Lore has no equivalent hard-isolation dimensions; assign after import if needed |

### What to Check in the Preview List

Before clicking **Import**, review the preview filters (**All**, **Importable**, **Conflicts or skipped**):

- **Exclude Lore-specific boot instructions:** Nodes like `core://agent` and `core://agent/<client>` often contain Lore-specific tool names (`lore_get_node`, `lore_create_node`), URI-tree rules, `priority` caps, or `glossary` instructions. Uncheck them during preview (or plan to rewrite them immediately after import) so they do not conflict with Kioku's built-in agent guidance.
- **Inspect duplicate-title conflicts:** Items matching an existing Kioku memory title are flagged as `Duplicate title · skip` and left unchecked by **Select importable**; check them manually only if you intentionally want both copies.
- **Note plaintext secret warnings:** Kioku scans imported bodies for common secret prefixes (private key blocks, AWS, GitHub, Slack, OpenAI, Anthropic, Kioku access keys, database URLs, and Bearer JWTs) and displays a non-blocking warning tag. Keep track of flagged entries for Step 3.

Click **Import (N memories)** to apply. Every imported memory receives an immutable Base30 short ID (`m-xxxxxx`), an initial `create` entry in version history, and—when an embedding model is enabled—automatic background vector backfill (`embed-backfill`).

## Step 3: Post-Import Cleanup & Hardening

Complete these four checks before cutting over your coding agents:

1. **Move plaintext secrets into Managed Credentials:**
   For every memory flagged with a secret warning (or any password, token, or private key you previously stored in Lore), create an entry on **Credentials** (supports up to 32 named fields, derived plaintext `uris`/`username` indexes, optional `tags`, and `allowed_realms`). Remove the plaintext secret from the memory body and leave only the service URL/host, port, role, and credential slug in natural language. Agents discover credentials via `kioku_list_credentials`, inject values into subprocesses with `kioku run -e VAR=<slug>[#<field>] -- <command>`, or—when explicitly authorized—reveal individual fields on demand via `kioku_reveal_credential`.
2. **Audit pinned boot memories:**
   Open **Memories** and check **Full** and **Catalog** pinned items. Remove leftover Lore tool instructions or URI-path conventions, and demote verbose reference notes from `full` to `index` or `none` so startup context stays crisp within the boot budgets (defaults: 7,000 characters for full expansion and 3,000 characters for the catalog slot).
3. **Run zero-model Hygiene check:**
   Open **Organize** and run **Hygiene check**. This deterministic pass requires no chat LLM: it rewrites any remaining legacy Lore URI references that uniquely resolve to an active memory, strips duplicate headings or legacy glossary lines, and lists unresolved references or broken `[[m-xxxxxx]]` links for manual review.
4. **Assign `realms` and `envs` if you use multi-device or work/personal isolation:**
   Imported memories start with `realms = []` (treated as general memories readable by every access key, including realm-scoped keys). If you intend to issue restricted keys (such as `allowed_realms = ['work']` on a work laptop), tag personal-only or work-only memories with the corresponding `realms` before issuing keys. Tag OS- or machine-specific notes with `envs` (such as `mac` or `linux`) to avoid cross-environment boot noise.
5. **Optional — refine with Organize:**
   If you configured a chat model, you can run **Standard** or **Cross-Memory** on **Organize** (or select a batch of entries on **Memories**) to generate concise `summary` fields, merge duplicates, and add missing `[[m-xxxxxx]]` links. All suggestions remain pending on **Organize** until you review and apply them.

## Step 4: Switch Agent Clients from Lore to Kioku

Client plugins and the `@kioku-memory/cli` tool live in [kioku-plugins](https://github.com/lonelyman0108/kioku-plugins). Perform the cutover per machine:

1. **Remove conflicting Lore client hooks and plugins:**

   ```bash
   npx @kioku-memory/cli clean --tool lore
   ```

   You can also launch `npx @kioku-memory/cli` with no arguments and press `x` in the interactive console. `kioku clean` removes Lore plugins, MCP entries, lifecycle hooks, environment variables, and Lore's managed `@~/.claude/lore-guidance.md` import line per platform without touching Lore server data, `~/.lore/docker`, or `~/.lore/config.json`.
2. **Connect your coding agents to Kioku:**

   ```bash
   npx @kioku-memory/cli connect
   ```

   Approve the confirmation code in the Kioku Web Console (`/authorize`), set each access key's `envs`, `allowed_realms`, `focus_realms`, write, and credential permissions, and let the CLI write client configs and install plugins.
3. **Verify the cutover:**

   ```bash
   npx @kioku-memory/cli doctor --all
   ```

   Restart each agent and start a new session to confirm:
   - Session start injects `<kioku-boot>` without duplicate Lore boot or recall blocks;
   - Prompts return relevant `<recall>` candidates and `kioku_search` / `kioku_get` work as expected;
   - If you migrated secrets into **Credentials**, `kioku run -e VAR=<slug> -- <command>` resolves them without printing plaintext.
4. **Retire Lore (optional):**
   Once every machine is verified, stop your Lore containers and securely delete any local Lore export `.json` files (especially if they still contain plaintext secrets or `app_settings` API keys).

## Troubleshooting

- **Uploaded file rejected as larger than 32 MiB:** Use **Fetch from URL** instead (supports up to 128 MiB), or prune obsolete entries in Lore before re-exporting.
- **Fetch from URL fails with redirect or `401` / `403`:** Enter the final canonical HTTPS URL directly (Kioku disables redirects on Lore fetches) and confirm the **API Token** matches Lore's `API_TOKEN`.
- **Semantic recall misses freshly imported memories:** Open **Background Tasks** in the console top bar (or **Settings › Routing**) to confirm a 1024-dim embedding model is enabled and `embed-backfill` has finished. Full-text `kioku_zh` BM25 recall is available immediately while backfill runs.
- **A realm-scoped key can still read imported personal memories:** Memories with `realms = []` are general memories readable by all keys. Tag personal-only memories with a dedicated realm (for example `personal`) so keys scoped to `allowed_realms = ['work']` cannot access them.
