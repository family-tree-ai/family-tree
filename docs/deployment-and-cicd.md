# Deployment & CI/CD

This document describes how **My Family Tree** is built, verified for privacy, configured across environments, deployed today, and how the deployment pipeline is planned to evolve.

## Build Pipeline

Running `npm run build` executes three sequential steps defined in [`package.json`](../package.json):

```bash
tsc -b && vite build && node scripts/check-dist.mjs
```

1. **Type Check (`tsc -b`):** Validates all TypeScript code across the project using `tsconfig.json`.
2. **Production Bundle (`vite build`):**
   - Bundles the React SPA into `dist/` using `base: './'` for relative asset resolution.
   - Applies route/view code splitting (`React.lazy` + `Suspense` for `MapView`/Leaflet, `AdminPage`/`ReviewPage`/`ResearchTree`/`FamilyInvites`, `ExportDialog`/`backup.ts`, `SettingsModal`, and `DocumentsGallery`) and `manualChunks` (`vendor-react`, `vendor-supabase`, `vendor-d3`, `vendor-leaflet`, `vendor-qr`) so all chunks stay below Vite's 500 KB threshold.
   - Runs the `keepPrivateDataOut()` Vite plugin (`vite.config.ts`), replacing any `*.local.json` imports with `export default null;` so local family files can never be bundled.
3. **Privacy Leak Gate (`node scripts/check-dist.mjs`):**
   - Scans `dist/` (`.js`, `.css`, `.html`, `.json`, `.txt`, `.map`) against distinctive strings extracted from any local `src/data/*.local.json` files on the build machine.
   - Fails the build immediately if any private family string or `.pdf` file is detected in `dist/`.

## Environment Variables

Defined in [`.env.example`](../.env.example):

| Variable | Required In | Visibility | Purpose |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Cloud mode / CI builds | Public | Supabase project URL (`https://<project-ref>.supabase.co`) |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Cloud mode / CI builds | Public | Supabase publishable/anon API key (safe for client bundles; protected by RLS) |
| `VITE_TURNSTILE_SITE_KEY` | Optional (Cloud mode) | Public | Cloudflare Turnstile public sitekey; enables bot protection on sign-in/magic-link, invite-join, and GEDCOM import (paired with Edge Function secrets `TURNSTILE_SECRET` and `TURNSTILE_HOSTNAMES`) |
| `VITE_SUPPORT_EMAIL` | Optional (Cloud mode) | Public | Dedicated support email address displayed in Landing, Settings, and Memorial pages (defaults to `support@myfamilytree.app`; paired with Edge Function secret `SUPPORT_EMAIL` — see [`docs/email-setup.md`](email-setup.md)) |
| `VITE_BACKEND` | Optional (local dev) | Local only | Set to `local` to force offline `localStorage` prototype mode even when Supabase keys are set |

> **Security Rule:** Secret keys (Supabase `service_role` key, database password, Google OAuth Client Secret, personal AI API keys) are **never** stored in `.env*` files committed to the repo, never prefixed with `VITE_`, and never shared in chat.

## Branching Model, Protection Rulesets & Environments

The repository remains **public** (providing unlimited GitHub Actions minutes, free GitHub Pages hosting, and free Branch Protection Rulesets & Environments with Required Reviewers) while enforcing strict public-repo privacy guardrails.

### Long-Lived Branches
- **`develop`** *(default branch)*: Integration branch. All `feat/*`, `fix/*`, `docs/*`, and `chore/*` Pull Requests target `develop`.
- **`production`**: Live production branch. Only updated via reviewed Pull Requests from `develop` (releases) or `hotfix/*` (which are back-merged into `develop`).
- `main` has been retired and renamed to `production`.

### GitHub Branch Protection Rulesets
- **`Protect production`:** Requires a Pull Request before merging, at least **1 approving review** (stale reviews dismissed on new pushes), and blocks force pushes and branch deletion.
- **`Protect develop`:** Requires a Pull Request before merging and blocks force pushes and branch deletion.
- *(Once `#7` adds the `CI` workflow, the `CI` required status check will be attached to both rulesets.)*

### GitHub Environments
- **`develop`:** Restricted to deployments from the `develop` branch only (auto-deploy allowed). Targets the isolated **`family-tree-dev`** Supabase project (`https://family-tree-ai.github.io/family-tree/dev/`).
- **`production`:** Restricted to deployments from the `production` branch only, with **Required Reviewers** enabled for manual deployment approval. Targets the live **`family-tree`** Supabase project (`https://family-tree-ai.github.io/family-tree/`).
- **`sync-prod-to-dev`:** Protected with **Required Reviewers** for manual `workflow_dispatch` runs of [`sync-prod-to-dev.yml`](../.github/workflows/sync-prod-to-dev.yml). Holds both production read credentials and develop write credentials inside a single isolated job so production data never leaves the ephemeral runner or gets uploaded as a workflow artifact.
- **`github-pages`:** Restricted to `production` for the current GitHub Pages workflow (until `#7` transitions to multi-environment GitHub Pages `/dev/` + `/`).

### Environment-Scoped Variables & Secrets (`develop` & `production`)
Each GitHub Environment (`develop` and `production`) stores its own isolated configuration — never committed to git and never shared in chat:

| Scope | Name | Kind | Purpose |
|---|---|---|---|
| `develop` / `production` | `VITE_SUPABASE_URL` | Variable | Public Supabase project URL for that environment |
| `develop` / `production` | `VITE_SUPABASE_PUBLISHABLE_KEY` | Variable | Public publishable API key for that environment (protected by RLS) |
| `production` | `SUPABASE_REGION` | Variable | Supabase AWS region (`ap-southeast-2` for prod) used to construct the Session Pooler URI |
| `production` | `SUPABASE_PROJECT_REF` | Secret | Project ref for constructing the project-isolated Session Pooler URI |
| `production` | `SUPABASE_DB_PASSWORD` | Secret | Project Postgres password for `supabase db push --remote` (zero account-wide token needed) |
| `sync-prod-to-dev` | `PROD_SUPABASE_REGION`, `DEV_SUPABASE_REGION` | Variable | AWS regions for production (`ap-southeast-2`) and develop (`eu-central-1`) Session Pooler discovery |
| `sync-prod-to-dev` | `PROD_SUPABASE_PROJECT_REF`, `DEV_SUPABASE_PROJECT_REF` | Secret | Supabase project refs for production (source) and develop (target) |
| `sync-prod-to-dev` | `PROD_SUPABASE_DB_PASSWORD`, `DEV_SUPABASE_DB_PASSWORD` | Secret | Postgres passwords for read-only production export and transactional develop restore |
| `sync-prod-to-dev` | `PROD_SUPABASE_SERVICE_ROLE_KEY`, `DEV_SUPABASE_SERVICE_ROLE_KEY` | Secret | Project `service_role` keys used solely to clear and copy the `photos` Storage bucket blobs |

> **Session Isolation:** Supabase stores browser auth tokens in `localStorage` keyed by project ref (`sb-<project-ref>-auth-token`), so separate Dev and Prod Supabase projects keep auth sessions completely isolated even under the same `github.io` origin. Legacy repository-level `VITE_SUPABASE_*` variables remain only until `#7` switches workflows to read from the `develop` and `production` environments.

## CI/CD Pipelines (GitHub Actions + GitHub Pages `gh-pages`)

Five GitHub Actions workflows automate quality gates, database migrations, independent `develop` (`/dev/`) and `production` (`/`) deployments on the `gh-pages` branch, versioned GitHub Releases, and on-demand production-to-develop data refreshes:

1. **PR & Branch CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):**
   - Runs on every Pull Request to `develop` or `production` (and pushes to feature branches).
   - Validates PR titles against Conventional Commits (`feat:`, `fix:`, `chore:`, `ci:`, `docs:`, `release:`, etc.).
   - Executes `npm ci`, `npm run lint` (ESLint flat config for TypeScript + React Hooks), `npm test` (Vitest unit tests), `npm run build` (`tsc -b` + `vite build` + `check-dist`), `npm run check-privacy` (prohibited-term, private-file, and secret scan), and spins up local Supabase (`supabase start` + `supabase db lint` + `npm run test:rls`) to validate all `supabase/migrations/`, synthetic `supabase/seed.sql`, and multi-tenant RLS/Storage security isolation.
2. **Develop Deployment ([`.github/workflows/deploy-develop.yml`](../.github/workflows/deploy-develop.yml)) + Supabase GitHub Integration:**
   - Triggers automatically on every push/merge to `develop` (or `workflow_dispatch`), using the `develop` GitHub Environment.
   - **Database migrations (`family-tree-dev`):** Owned by the native **Supabase GitHub Integration** connected to `develop` (synthetic `supabase/seed.sql` remains for local dev via `npm run db:reset:local` and CI validation).
   - **Frontend deployment (`/dev/`):** `deploy-develop.yml` builds the SPA with `develop` variables, injects `<meta name="robots" content="noindex, nofollow">` + `robots.txt`, publishes `dist/` to `gh-pages` under `/dev/` (preserving root `/`), and runs a post-deploy smoke test on `https://family-tree-ai.github.io/family-tree/dev/`.
3. **Production Deployment ([`.github/workflows/deploy-production.yml`](../.github/workflows/deploy-production.yml)):**
   - Triggers on push to `production` (or `workflow_dispatch`, with an optional `ref` input to re-deploy a known-good `vX.Y.Z` tag for rollback), gated by the `production` GitHub Environment's **Required Reviewers** approval.
   - Runs `supabase db push` against `family-tree-prod` (**never** runs `seed.sql`), builds the SPA with `production` variables, publishes `dist/` to `gh-pages` root `/` with `exclude_assets: 'dev'` (preserving `/dev/`), and runs a post-deploy smoke test on `/` and `/privacy.html`.
4. **Automated Tagging & GitHub Releases ([`.github/workflows/release.yml`](../.github/workflows/release.yml)):**
   - Triggers automatically via `workflow_run` after `Deploy Production` succeeds on `production` (or via `workflow_dispatch`).
   - Reads `version` from `package.json`, creates and pushes the annotated Git tag `v<version>` (skipping if the tag already exists, e.g. during a rollback re-deploy), and publishes a GitHub Release combining the matching `CHANGELOG.md` section with auto-generated notes (`.github/release.yml`). See [`docs/RELEASE.md`](RELEASE.md) for the full release, hotfix, and rollback runbook.
5. **Sync Production Data to Develop ([`.github/workflows/sync-prod-to-dev.yml`](../.github/workflows/sync-prod-to-dev.yml)):**
   - Triggered manually via `workflow_dispatch` with confirmation input `confirm: "sync-dev"`, gated by the `sync-prod-to-dev` GitHub Environment's **Required Reviewers** approval.
   - Runs [`scripts/sync-prod-to-dev.mjs`](../scripts/sync-prod-to-dev.mjs) inside a single runner: clears the `family-tree-dev` `photos` Storage bucket and copies all production `photos` objects, reads production `auth` and `public` tables strictly in `READ ONLY` transactions, clears and restores all `auth` and `public` rows on `family-tree-dev` in a single atomic transaction while rewriting all production Supabase URLs to the dev project ref, and verifies exact row/storage counts (logging counts only — zero PII, emails, or artifacts).

```mermaid
flowchart LR
    PR["PR -> develop / production"] --> CI["ci.yml: PR title + lint + test + build + privacy + DB lint"]
    DevPush["Merge -> develop"] --> DevDB["Supabase GitHub Integration (family-tree-dev migrations)"]
    DevPush --> DevDeploy["deploy-develop.yml: gh-pages /dev/ (noindex) + smoke test"]
    ProdPush["Release PR -> production"] --> Gate["Required Reviewers approval"] --> ProdDB["supabase db push (family-tree-prod)"] --> ProdDeploy["gh-pages / (preserve /dev/) + smoke test"] --> Rel["release.yml: vX.Y.Z tag + GitHub Release"]
```

*(Legacy `.github/workflows/deploy.yml` and repository-level `VITE_SUPABASE_*` variables are retired once `gh-pages` multi-environment deployments are verified live.)*

### Google OAuth & Supabase Redirect Configuration

We maintain two completely isolated environments (see [`SETUP.md`](../SETUP.md)):

| Environment | GitHub Pages URL | Supabase Site URL | Supabase Redirect URLs | Google OAuth Client |
|---|---|---|---|---|
| **Develop (`family-tree-dev`)** | `https://family-tree-ai.github.io/family-tree/dev/` | `https://family-tree-ai.github.io/family-tree/dev/` | `http://localhost:5173/**`, `https://family-tree-ai.github.io/family-tree/dev/**` | Separate Dev OAuth client (Testing mode; JS origins: `http://localhost:5173`, `https://family-tree-ai.github.io`) |
| **Production (`family-tree`)** | `https://family-tree-ai.github.io/family-tree/` | `https://family-tree-ai.github.io/family-tree/` | `https://family-tree-ai.github.io/family-tree/**` | Published Prod OAuth client (JS origin: `https://family-tree-ai.github.io`) |

- **Google Cloud Console Authorized Redirect URI (per client):** `https://<env-project-ref>.supabase.co/auth/v1/callback`.
- **Troubleshooting Post-Login 404 Redirects:** `AuthGate.tsx` passes `location.origin + location.pathname` dynamically as `redirectTo`. If that URL is missing from Supabase's **Redirect URLs** allowlist, Supabase Auth silently falls back to the configured **Site URL** (which causes a `404` if `Site URL` still points to a previous repository or domain). Update both **Site URL** and **Redirect URLs** in **Supabase Dashboard -> Authentication -> URL Configuration**.

## Planned Deployment & CI/CD Architecture (Issue `#9` Epic)

The repository has an active roadmap under the **Cloud Deployment & CI/CD** milestone (`#9`) to upgrade from single-branch GitHub Pages to a full multi-environment pipeline:

| Phase | Tracking Issues | Planned Architecture |
|---|---|---|
| **Phase 1 — Branches & Isolated Envs** | `#3` (done), `#4` (done) | Protected `develop` and `production` branches with GitHub Environments (`#3`), plus isolated `develop` (`family-tree-dev`) and `production` (`family-tree`) Supabase projects and Google OAuth clients (`#4`) |
| **Phase 2 — Automated DB Migrations** | `#1` (in review) | Supabase CLI migrations (`supabase/migrations/`), `supabase/config.toml`, synthetic `supabase/seed.sql`, and `db:*` npm scripts |
| **Phase 3 — Cloudflare Workers *(Deferred)*** | `#5`, `#6` | Deferred while public on free GitHub Pages; future upgrade to **Cloudflare Workers with Static Assets** and edge bot/AI-bot content rendering |
| **Phase 4 — Full GitHub Actions CI/CD** | `#7` (in review) | `ci.yml` PR checks (build, privacy scan, Supabase migration validation), automated `deploy-develop.yml` (`/dev/`), and gated `deploy-production.yml` (`/`) via `gh-pages` |
| **Phase 5 — Releases & Quality Gates** | `#8` (in review) | ESLint (`npm run lint`), Vitest (`npm test`), Conventional Commits PR title check, `npm run release:prepare`, automated `release.yml` tagging & GitHub Releases, and `docs/RELEASE.md` runbook |
