# Deployment & CI/CD

This document describes how **My Family Tree** is built, verified for privacy, configured across environments, deployed today, and how the deployment pipeline is planned to evolve.

## Build Pipeline

Running `npm run build` executes four sequential steps defined in [`package.json`](../package.json):

```bash
tsc -b && tsc -p tsconfig.worker.json --noEmit && vite build && node scripts/check-dist.mjs
```

1. **Type Check (`tsc -b` + `tsc -p tsconfig.worker.json --noEmit`):** Validates all React SPA TypeScript code (`tsconfig.json`) and the Cloudflare Worker runtime (`src/worker.ts` against generated `worker-configuration.d.ts`).
2. **Production Bundle (`vite build` / `npm run build:worker`):**
   - `npm run build` bundles the React SPA into `dist/` using `base: './'` for relative asset resolution (GitHub Pages `/family-tree/` and `/family-tree/dev/`).
   - `npm run build:worker` bundles with `--base=/` for root-hosted Cloudflare Workers deployments (`family-tree-dev` and `family-tree-prod`).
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
- **`Protect production`:** Requires a Pull Request before merging, at least **1 approving review** (stale reviews dismissed on new pushes), the **`CI`** required status check, and blocks force pushes and branch deletion.
- **`Protect develop`:** Requires a Pull Request before merging, the **`CI`** required status check, and blocks force pushes and branch deletion.

### GitHub Environments
- **`develop`:** Restricted to deployments from the `develop` branch only (auto-deploy allowed). Targets the isolated **`family-tree-dev`** Supabase project (`https://family-tree-ai.github.io/family-tree/dev/`).
- **`production`:** Restricted to deployments from the `production` branch only, with **Required Reviewers** enabled for manual deployment approval. Targets the live **`family-tree`** Supabase project (`https://family-tree-ai.github.io/family-tree/`).
- **`sync-prod-to-dev`:** Protected with **Required Reviewers** for manual `workflow_dispatch` runs of [`sync-prod-to-dev.yml`](../.github/workflows/sync-prod-to-dev.yml). Holds both production read credentials and develop write credentials inside a single isolated job so production data never leaves the ephemeral runner or gets uploaded as a workflow artifact.

### Environment-Scoped Variables & Secrets (`develop` & `production`)
Each GitHub Environment (`develop` and `production`) stores its own isolated configuration — never committed to git and never shared in chat:

| Scope | Name | Kind | Purpose |
|---|---|---|---|
| `develop` / `production` | `VITE_SUPABASE_URL` | Variable | Public Supabase project URL for that environment |
| `develop` / `production` | `VITE_SUPABASE_PUBLISHABLE_KEY` | Variable | Public publishable API key for that environment (protected by RLS) |
| `develop` / `production` | `CLOUDFLARE_API_TOKEN` | Secret | Cloudflare API token scoped to **Workers Scripts: Edit** + **Account Settings: Read**; enables Cloudflare Workers deploys when set |
| `develop` / `production` | `CLOUDFLARE_ACCOUNT_ID` | Secret | Target Cloudflare Account ID; enables Cloudflare Workers deploys when set alongside `CLOUDFLARE_API_TOKEN` |
| `develop` / `production` | `WORKER_SITE_URL` | Variable *(optional)* | Canonical Worker URL (e.g., `https://dev.<domain>` or `https://family-tree-dev.<subdomain>.workers.dev`) passed as `SITE_URL` and used for post-deploy smoke checks |
| `develop` / `production` | `DISABLE_GITHUB_PAGES` | Variable *(optional)* | Set to `true` only after Cloudflare Workers `production` (including OAuth sign-in) is verified live to retire `gh-pages` publishing |
| `production` | `SUPABASE_REGION` | Variable | Supabase AWS region (`ap-southeast-2` for prod) used to construct the Session Pooler URI |
| `production` | `SUPABASE_PROJECT_REF` | Secret | Project ref for constructing the project-isolated Session Pooler URI |
| `production` | `SUPABASE_DB_PASSWORD` | Secret | Project Postgres password for `supabase db push --remote` (zero account-wide token needed) |
| `sync-prod-to-dev` | `PROD_SUPABASE_REGION`, `DEV_SUPABASE_REGION` | Variable | AWS regions for production (`ap-southeast-2`) and develop (`eu-central-1`) Session Pooler discovery |
| `sync-prod-to-dev` | `PROD_SUPABASE_PROJECT_REF`, `DEV_SUPABASE_PROJECT_REF` | Secret | Supabase project refs for production (source) and develop (target) |
| `sync-prod-to-dev` | `PROD_SUPABASE_DB_PASSWORD`, `DEV_SUPABASE_DB_PASSWORD` | Secret | Postgres passwords for read-only production export and transactional develop restore |
| `sync-prod-to-dev` | `PROD_SUPABASE_SERVICE_ROLE_KEY`, `DEV_SUPABASE_SERVICE_ROLE_KEY` | Secret | Project `service_role` keys used solely to clear and copy the `photos` Storage bucket blobs |

> **Session Isolation:** Supabase stores browser auth tokens in `localStorage` keyed by project ref (`sb-<project-ref>-auth-token`), so separate Dev and Prod Supabase projects keep auth sessions completely isolated even under the same `github.io` origin. Legacy repository-level `VITE_SUPABASE_*` variables have been retired; all deployment workflows read strictly from their environment-scoped variables.

## CI/CD Pipelines (GitHub Actions + GitHub Pages `gh-pages`)

Five GitHub Actions workflows automate quality gates, database migrations, independent `develop` (`/dev/`) and `production` (`/`) deployments on the `gh-pages` branch, versioned GitHub Releases, and on-demand production-to-develop data refreshes:

1. **PR & Branch CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)):**
   - Runs on every Pull Request to `develop` or `production` (and pushes to feature branches).
   - Validates PR titles against Conventional Commits (`feat:`, `fix:`, `chore:`, `ci:`, `docs:`, `release:`, etc.).
   - Executes `npm ci`, `npm run lint` (ESLint flat config for TypeScript + React Hooks), `npm test` (Vitest unit tests, including `src/worker.test.ts`), `npm run build` (`tsc -b` + `tsconfig.worker.json` + `vite build` + `check-dist`), `npm run check-privacy` (prohibited-term, private-file, and secret scan), Cloudflare Worker dry-run packaging (`wrangler deploy --env develop --dry-run` and `--env production --dry-run`), and spins up local Supabase (`supabase start` + `supabase db lint` + `npm run test:rls`) to validate all `supabase/migrations/`, synthetic `supabase/seed.sql`, and multi-tenant RLS/Storage security isolation.
2. **Develop Deployment ([`.github/workflows/deploy-develop.yml`](../.github/workflows/deploy-develop.yml)) + Supabase GitHub Integration:**
   - Triggers automatically on every push/merge to `develop` (or `workflow_dispatch`), using the `develop` GitHub Environment.
   - **Database migrations (`family-tree-dev`):** Owned by the native **Supabase GitHub Integration** connected to `develop` (synthetic `supabase/seed.sql` remains for local dev via `npm run db:reset:local` and CI validation).
   - **Frontend deployment (GitHub Pages `/dev/` + staged Cloudflare Worker `family-tree-dev`):** Publishes `dist/` to `gh-pages` under `/dev/` (unless `DISABLE_GITHUB_PAGES=true`). Whenever `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are set in the `develop` environment, also builds with `npm run build:worker` (`--base=/` + `noindex`), deploys `family-tree-dev` via `wrangler deploy --env develop`, and smoke-tests `/`, `/healthz`, `/robots.txt` (`Disallow: /`), and `/privacy.html`.
3. **Production Deployment ([`.github/workflows/deploy-production.yml`](../.github/workflows/deploy-production.yml)):**
   - Triggers on push to `production` (or `workflow_dispatch`, with an optional `ref` input to re-deploy a known-good `vX.Y.Z` tag for rollback), gated by the `production` GitHub Environment's **Required Reviewers** approval.
   - Runs `supabase db push` against `family-tree-prod` (**never** runs `seed.sql`), publishes `dist/` to `gh-pages` root `/` with `exclude_assets: 'dev'` (unless `DISABLE_GITHUB_PAGES=true`), and—when `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` are configured—builds with `npm run build:worker`, deploys `family-tree-prod` via `wrangler deploy --env production`, and smoke-tests `/`, `/healthz`, `/robots.txt`, and `/privacy.html`.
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

*(Legacy `.github/workflows/deploy.yml` and repository-level `VITE_SUPABASE_*` variables have been retired now that `gh-pages` multi-environment deployments are live.)*

### Google OAuth & Supabase Redirect Configuration

We maintain two completely isolated environments (see [`SETUP.md`](../SETUP.md)):

| Environment | Hosting URLs (GitHub Pages / Cloudflare Worker) | Supabase Site URL | Supabase Redirect URLs | Google OAuth Client |
|---|---|---|---|---|
| **Develop (`family-tree-dev`)** | `https://family-tree-ai.github.io/family-tree/dev/` / `https://family-tree-dev.family-tree-b20.workers.dev/` | `https://family-tree-dev.family-tree-b20.workers.dev/` *(or GH Pages `/dev/` during transition)* | `http://localhost:5173/**`, `https://family-tree-ai.github.io/family-tree/dev/**`, `https://family-tree-dev.family-tree-b20.workers.dev/**` | Separate Dev OAuth client (Testing mode; JS origins: `http://localhost:5173`, `https://family-tree-ai.github.io`, `https://family-tree-dev.family-tree-b20.workers.dev`) |
| **Production (`family-tree`)** | `https://family-tree-ai.github.io/family-tree/` / `https://family-tree-prod.family-tree-b20.workers.dev/` | `https://family-tree-prod.family-tree-b20.workers.dev/` *(or GH Pages `/` during transition)* | `https://family-tree-ai.github.io/family-tree/**`, `https://family-tree-prod.family-tree-b20.workers.dev/**` | Published Prod OAuth client (JS origins: `https://family-tree-ai.github.io`, `https://family-tree-prod.family-tree-b20.workers.dev`) |

- **Google Cloud Console Authorized Redirect URI (per client):** `https://<env-project-ref>.supabase.co/auth/v1/callback`.
- **Troubleshooting Post-Login 404 Redirects:** `AuthGate.tsx` passes `location.origin + location.pathname` dynamically as `redirectTo`. If that URL is missing from Supabase's **Redirect URLs** allowlist, Supabase Auth silently falls back to the configured **Site URL** (which causes a `404` if `Site URL` still points to a previous repository or domain). Update both **Site URL** and **Redirect URLs** in **Supabase Dashboard -> Authentication -> URL Configuration**.

## Cloudflare Workers with Static Assets (`wrangler.jsonc` & `src/worker.ts`)

Issue `#5` introduces a **Cloudflare Workers with Static Assets** runtime alongside GitHub Pages so the platform can transition cleanly to edge hosting without downtime:

- **Configuration ([`wrangler.jsonc`](../wrangler.jsonc)):**
  - `main`: `src/worker.ts` with `nodejs_compat`, Workers Logs (`head_sampling_rate: 1`), and Traces enabled.
  - `assets`: `{ "directory": "./dist", "binding": "ASSETS", "not_found_handling": "single-page-application", "run_worker_first": ["/", "/api/*", "/healthz", "/robots.txt", "/sitemap.xml", "/llms.txt", "/llms-full.txt", "/person/*"] }`.
  - Isolated environments: `env.develop` (`family-tree-dev`) and `env.production` (`family-tree-prod`), each with its own non-secret `APP_ENV`, `SITE_URL`, `SUPABASE_URL`, and `SUPABASE_PUBLISHABLE_KEY` vars.
  - Binding types are generated into `worker-configuration.d.ts` via `npm run types:worker` (never hand-edited).
- **Worker Entry Point ([`src/worker.ts`](../src/worker.ts), [`src/worker/publicTree.ts`](../src/worker/publicTree.ts), [`src/worker/renderers.ts`](../src/worker/renderers.ts)):**
  - Serves `GET /healthz` (JSON environment readiness), environment-aware `GET /robots.txt` (`Disallow: /` + `X-Robots-Tag: noindex, nofollow` outside production; explicit public crawl rules + `Sitemap:` in production), and explicit `404` JSON on `/api/*`.
  - **Public Bot & AI-Bot Endpoints (`#6`):** Serves `/sitemap.xml`, `/llms.txt`, `/llms-full.txt`, `/person/:id` (semantic HTML with Open Graph, Schema.org `Person` JSON-LD, and graceful human-browser handoff to `/#p=:id`), `/person/:id.md` (token-efficient Markdown profile), and a bot-UA semantic HTML overview on `/` (`Vary: User-Agent`, while interactive human browsers continue getting the Vite SPA via `env.ASSETS.fetch(request)`).
  - **Privacy & Edge Caching:** Fetches data exclusively via Supabase's `guest_tree()` RPC using `SUPABASE_PUBLISHABLE_KEY` (never `service_role`), defensively filters output strictly to deceased individuals (zero living names/IDs/details and zero `fromSource` research copies), caches production `200` responses in Cloudflare's Cache API with `Cache-Control: public, max-age=300, s-maxage=3600, stale-while-revalidate=86400`, and keeps `develop` uncached (`no-store`) with `X-Robots-Tag: noindex, nofollow`.
  - Streams all other static/SPA requests through `env.ASSETS.fetch(request)` with baseline security headers (`X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`).
- **Local Preview & Manual Deploy Commands:**
  ```bash
  npm run build:worker     # Builds dist/ with --base=/ for Worker root hosting
  npm run dev:worker       # Starts local Wrangler preview (http://localhost:8787)
  npm run deploy:dev       # Deploys family-tree-dev (--env develop)
  npm run deploy:prod      # Deploys family-tree-prod (--env production)
  ```
- **Zero-Downtime Cutover Checklist (External Dashboard Steps):**
  1. In **GitHub → Settings → Environments**, add `CLOUDFLARE_API_TOKEN` (scoped to *Workers Scripts: Edit* + *Account Settings: Read*) and `CLOUDFLARE_ACCOUNT_ID` secrets to both `develop` and `production`.
  2. Optionally bind custom domains (`dev.<domain>`, `<domain>`) in `wrangler.jsonc` (`routes`) and set `WORKER_SITE_URL` in each GitHub Environment (or use the assigned `*.workers.dev` URLs).
  3. Add the Dev and Prod Worker URLs (`https://<worker-host>/**`) to **Supabase Dashboard → Authentication → URL Configuration** (**Redirect URLs** and **Site URL**) and add `https://<worker-host>` to **Google Cloud Console → OAuth 2.0 Client → Authorized JavaScript origins**.
  4. Verify Google OAuth sign-in, PKCE callback, hash deep links (`#p=...&view=...`), and `/privacy.html` on both Dev and Prod Workers, then set `DISABLE_GITHUB_PAGES=true` in the GitHub Environments (or remove the `gh-pages` steps) to retire GitHub Pages.

## Planned Deployment & CI/CD Architecture (Issue `#9` Epic)

The repository has an active roadmap under the **Cloud Deployment & CI/CD** milestone (`#9`) to upgrade from single-branch GitHub Pages to a full multi-environment pipeline:

| Phase | Tracking Issues | Planned Architecture |
|---|---|---|
| **Phase 1 — Branches & Isolated Envs** | `#3` (done), `#4` (done) | Protected `develop` and `production` branches with GitHub Environments (`#3`), plus isolated `develop` (`family-tree-dev`) and `production` (`family-tree`) Supabase projects and Google OAuth clients (`#4`) |
| **Phase 2 — Automated DB Migrations** | `#1` (done) | Supabase CLI migrations (`supabase/migrations/`), `supabase/config.toml`, synthetic `supabase/seed.sql`, and `db:*` npm scripts |
| **Phase 3 — Cloudflare Workers** | `#5` (done), `#6` (done) | **Cloudflare Workers with Static Assets** (`wrangler.jsonc`, `src/worker.ts`, staged CI/CD cutover in `#5`) and edge search/AI-bot public tree rendering (`/robots.txt`, `/sitemap.xml`, `/llms.txt`, `/llms-full.txt`, `/person/:id`, `/person/:id.md`, edge caching, `#6`) |
| **Phase 4 — Full GitHub Actions CI/CD** | `#7` (done) | `ci.yml` PR checks (build, privacy scan, Wrangler dry-run, Supabase migration validation), automated `deploy-develop.yml`, and gated `deploy-production.yml` (legacy `deploy.yml` retired) |
| **Phase 5 — Releases & Quality Gates** | `#8` (done) | ESLint (`npm run lint`), Vitest (`npm test`), Conventional Commits PR title check, `npm run release:prepare`, automated `release.yml` tagging & GitHub Releases, and `docs/RELEASE.md` runbook |
