# Processes & Workflows

This document defines the day-to-day development, collaboration, privacy, design, release, and documentation workflows for **My Family Tree**.

## Local Development Setup

```bash
# 1. Install dependencies
npm install

# 2. Configure cloud environment (optional for local-only prototype)
cp .env.example .env.local
# Fill in VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY

# 3. Start local dev server connected to Supabase (http://localhost:5173)
npm run dev

# Or run offline prototype backed by localStorage
VITE_BACKEND=local npx vite --port 5174

# 4. Run quality gates (lint, unit tests, typecheck + Vite build + privacy leak check)
npm run lint
npm test
npm run build
```

### Useful Utility Scripts (`package.json` & `scripts/`)

| Command / Script | Purpose |
|---|---|
| `npm run lint` | Runs ESLint (flat config for TypeScript + React Hooks) across `src/` |
| `npm test` | Runs Vitest unit tests once (`vitest run`) covering core pure logic in `src/lib/` |
| `npm run test:watch` | Runs Vitest in interactive watch mode |
| `npm run test:rls` | Runs the automated multi-tenant RLS, privacy, and Storage security test suite (`scripts/test-rls.mjs`) against a running local Supabase instance |
| `npm run release:prepare` | Computes the next SemVer version from Conventional Commits, bumps `package.json`/`package-lock.json`, and updates `CHANGELOG.md` (`scripts/release-bump.mjs`) |
| `npm run check-dist` | Scans `dist/` to ensure no private family strings or PDFs leaked into the build |
| `npm run check-privacy` | Scans tracked repository files for prohibited genealogy site terms, private local files, and hardcoded secrets |
| `npm run import:gedcom` | Parses a local `.ged` file into local JSON format (`scripts/import-gedcom.mjs`) |
| `npm run geocode` | Geocodes place names for the map cache (`scripts/geocode.ts`) |
| `npm run prepare-upload` | Copies safe project files into `upload.local/` (batched in sets of 100) and scans for family names and prohibited site names |
| `npm run db:migration:new <name>` | Creates a new timestamped Supabase CLI migration under `supabase/migrations/` |
| `npm run db:lint` | Lints local Supabase SQL schema/migrations via `supabase db lint` |
| `npm run db:reset:local` | Rebuilds the local Supabase database from `supabase/migrations/` and loads synthetic `supabase/seed.sql` |
| `npm run build:worker` | Type-checks, builds `dist/` with `--base=/` for Cloudflare Workers root hosting, and runs `check-dist` |
| `npm run dev:worker` | Runs local Cloudflare Workers preview (`wrangler dev`) serving built `dist/` via `src/worker.ts` |
| `npm run deploy:dev` | Deploys the `family-tree-dev` Cloudflare Worker (`wrangler deploy --env develop`) |
| `npm run deploy:prod` | Deploys the `family-tree-prod` Cloudflare Worker (`wrangler deploy --env production`) |
| `npm run types:worker` | Regenerates `worker-configuration.d.ts` from `wrangler.jsonc` (`wrangler types --strict-vars=false`) |
| `scripts/mockup-to-pdf.mjs` | Renders an HTML mockup into a PDF |
| `scripts/session-to-markdown.mjs` | Converts session transcripts to Markdown |

## Contributor Workflows (Partner vs. Owner)

Because the repository is shared between collaborators with different local setups:

- **Git Workflow (Collaborators & AI Coding Agents):**
  1. Verify or create a **GitHub Issue** before starting work (see [Issue Tracking](ISSUE-TRACKING.md)).
  2. Create a new **git worktree** and branch following `<prefix>/<issue-number>-<short-slug>` (e.g., `feat/6-bot-content`, `fix/12-oauth-redirect`, `docs/14-app-documentation`), based on `develop` (or `production` for urgent `hotfix/*` fixes, which must be back-merged into `develop`).
  3. Commit using Conventional Commits referencing the issue (e.g., `docs(app): add architecture and feature guides (#14)`). Pull Request titles must also follow Conventional Commits (enforced in `ci.yml`).
  4. Verify `npm run lint`, `npm test`, and `npm run build` pass (and verify visually in a real browser on desktop and `720px` mobile for UI changes).
  5. Push the branch, open a **Pull Request** targeting `develop` (or `production` for releases/hotfixes — see [`docs/RELEASE.md`](RELEASE.md)) with `Closes #<number>`, and update the issue status to `In Review`. Direct pushes to `develop` and `production` are blocked by GitHub Branch Protection Rulesets.
- **Browser Upload Workflow (Owner's Machine):**
  - `git` and `gh` are never run on the owner's machine.
  - After changes, run `npm run prepare-upload`, which outputs safe files into `upload.local/` (split into folders `01`, `02`, … if over 100 files) and aborts if any private name or prohibited site name is found.
  - Because direct pushes to `develop` and `production` are blocked, upload the contents of `upload.local/` via GitHub's web UI (`Add file -> Upload files`) on the default **`develop`** branch and select **"Create a new branch for this commit and start a pull request"** targeting `develop`. Merge into `production` via a release Pull Request when ready to deploy. Manually delete any removed files via a PR targeting `develop` as well.

## GitHub Issue Tracking Lifecycle

Every meaningful change (code, database migrations, infrastructure, CI/CD, or documentation) must be linked to a GitHub Issue in `family-tree-ai/family-tree`. Every new ticket must include a native Issue Type, **Priority** (native `Priority` field + `priority:*` label), and native GitHub **Relationships** (`Blocked by`/`Blocking` dependencies and parent Epic `Sub-issues`). Agents must manage the **entire working session** inside the ticket — posting kickoff plans, decisions, progress checkpoints, and verification summaries, and uploading/updating standalone session artifacts (plans, specs, walkthroughs, reports) as independent files on the `issue-artifacts` orphan branch (`issue-<N>/<filename>`) linked from the ticket. Full details and CLI commands live in [`docs/ISSUE-TRACKING.md`](ISSUE-TRACKING.md).

Summary of the status lifecycle:
1. **`Todo`** (`status:todo`) — Issue created with native Issue Type (`Task`, `Feature`, or `Bug`), Priority (`Priority` field + `priority:*` label), native Relationships (`Blocked by` / Epic `Sub-issues`), labels, scope checklist, and acceptance criteria.
2. **`In Progress`** (`status:in-progress`) — Set immediately when work starts.
3. **`Blocked`** (`status:blocked`) — Set with an explanatory comment if external input, secrets, or dependencies block progress.
4. **`In Review`** (`status:in-review`) — Set when the PR is open and ready for review; completed checklist items checked off.
5. **`Done`** (`status:done`) — Issue closed automatically on PR merge (`Closes #<number>`) or closed manually once verified.

## Project-Local Agent Skills (`.agents/skills/`)

Repository-scoped Antigravity skills live under `.agents/skills/` and are discovered only inside `family-tree-ai/family-tree`:

| Skill | Path | Purpose |
|---|---|---|
| `implement-next-tasks` | [`.agents/skills/implement-next-tasks/SKILL.md`](../.agents/skills/implement-next-tasks/SKILL.md) | Prompts the user first for how many tasks (`N`) they agree to implement in parallel, discovers and ranks eligible unblocked GitHub Issues by Priority, and executes `1` task directly or `N > 1` tasks in parallel using isolated git worktrees from `develop`, full ticket lifecycle updates, `docs/` updates, verification gates, and PRs targeting `develop`. |

## Visual & UI Change Process (Mockup-First)

1. **Design Mockup First:** Every new screen or visual redesign starts as an HTML mockup (saved in `docs/mockups/`) and requires explicit approval before coding.
2. **Design Consistency:** Follow the warm classic Material 3 design language (`docs/pages-and-ui.md#design-system--responsive-rules`).
3. **Verification Definition of Done:**
   - `npm run build` passes with zero TypeScript or privacy-check errors.
   - Verified in a real browser (Chrome/Edge) at both **desktop** and **mobile (`720px` breakpoint)** widths, including RTL (Hebrew) and LTR (English/French) layouts when relevant.

## Privacy & Public-Repository Guardrails

All contributors and AI agents must strictly enforce these rules:

- **English-Only Repository:** All documentation, code comments, scripts, mockups, commit messages, issues, and PRs must be written in English. Non-English text is allowed **only** for application localization/i18n (`src/lib/i18n.ts`, `src/lib/nativeLangs.ts`, localized UI strings, or multilingual script handling).
- **Zero Personal Family Data:** Never write real family member names or private details of living individuals in any tracked file, issue, commit, or PR.
- **Zero Secrets:** Never commit or paste database passwords, Supabase `service_role` keys, OAuth client secrets, or personal AI API keys.
- **No Commercial Genealogy Site Names:** Never mention commercial genealogy websites by name anywhere in code, docs, mockups, or source titles; use generic terms like "GEDCOM" or "genealogy software and websites".
- **Living Person Research Limits:** Name and family relationship only, sourced from genealogical records or obituaries; never addresses, phone numbers, social media profiles, or photos. Never bypass site bot checks or access protections.

## Documentation Maintenance

The files in `docs/` are **living documentation** and must stay synchronized with the codebase. Whenever a PR introduces a meaningful change, update the affected doc(s) in the **same PR**:

| What Changed | Documentation File(s) to Update |
|---|---|
| Tech stack, build plugins, backend modes, directory layout, or security boundaries | `docs/architecture.md` |
| New or modified user/admin features, scoring rules, events, i18n, export, or product roadmap | `docs/features.md` |
| New or modified screens, tabs, modals, URL hash params, design tokens, or responsive rules | `docs/pages-and-ui.md` |
| `supabase/migrations/`, tables, RLS policies, RPCs, triggers, Storage, or `cloudStore.ts`/`store.ts` | `docs/database-and-api.md` |
| `.github/workflows/`, Cloudflare Workers, env vars, build scripts, or release pipelines | `docs/deployment-and-cicd.md` |
| Dev setup, npm scripts, branching/PR rules, issue tracking, upload process, or agent workflows | `docs/processes-and-workflows.md` (and `docs/ISSUE-TRACKING.md` if tracking rules change) |
| Adding or removing a doc file in `docs/` | `docs/README.md` |
