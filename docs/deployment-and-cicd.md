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
- **`develop`:** Restricted to deployments from the `develop` branch only (auto-deploy allowed).
- **`production`:** Restricted to deployments from the `production` branch only, with **Required Reviewers** enabled for manual deployment approval.
- **`github-pages`:** Restricted to `production` for the current GitHub Pages workflow (until `#7` transitions to multi-environment GitHub Pages `/dev/` + `/`).

## Current Deployment (GitHub Pages)

The live site is currently deployed via GitHub Actions ([`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml)):

```mermaid
flowchart LR
    Push["Push to production (or manual workflow_dispatch)"] --> Build["Job: build (ubuntu-latest, Node 22)"]
    Build --> CI["npm ci -> npm run build (with VITE_SUPABASE_* repo vars)"]
    CI --> Artifact["upload-pages-artifact (dist/)"]
    Artifact --> Deploy["Job: deploy (deploy-pages -> github-pages env)"]
```

- **Trigger:** Every push to `production` (via merged release/hotfix PR), or manual trigger (`workflow_dispatch`).
- **Concurrency:** `group: pages` with `cancel-in-progress: true`.
- **GitHub Repository Variables Required:** `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`.
- **Database Updates (Current):** When `supabase/schema.sql` changes, it is currently applied manually in the Supabase SQL Editor (idempotent script, to be replaced by Supabase CLI migrations in `#1`).

### Google OAuth & Supabase Redirect Configuration

For production and local environments (see [`SETUP.md`](../SETUP.md)):
- **Google Cloud Console:** Authorized JavaScript origins include `http://localhost:5173` and the live site origin (`https://family-tree-ai.github.io`); Authorized redirect URI points to `https://<project-ref>.supabase.co/auth/v1/callback`.
- **Supabase Auth URL Configuration:** `Site URL` is set to the live site URL (`https://family-tree-ai.github.io/family-tree/`), with `http://localhost:5173/**` and `https://family-tree-ai.github.io/family-tree/**` listed under `Redirect URLs`.
- **Troubleshooting Post-Login 404 Redirects:** `AuthGate.tsx` passes `location.origin + location.pathname` dynamically as `redirectTo`. If that URL is missing from Supabase's **Redirect URLs** allowlist, Supabase Auth silently falls back to the configured **Site URL** (which causes a `404` if `Site URL` still points to a previous repository or domain). Update both **Site URL** and **Redirect URLs** in **Supabase Dashboard -> Authentication -> URL Configuration**.

## Planned Deployment & CI/CD Architecture (Issue `#9` Epic)

The repository has an active roadmap under the **Cloud Deployment & CI/CD** milestone (`#9`) to upgrade from single-branch GitHub Pages to a full multi-environment pipeline:

| Phase | Tracking Issues | Planned Architecture |
|---|---|---|
| **Phase 1 — Branches & Isolated Envs** | `#3` (in review), `#4` | Protected `develop` and `production` branches with GitHub Environments (`#3`), plus isolated `develop` and `production` Supabase projects and Google OAuth clients (`#4`) |
| **Phase 2 — Automated DB Migrations** | `#1` | Adopt Supabase CLI migrations and synthetic seeding so zero manual SQL Editor changes are needed |
| **Phase 3 — Cloudflare Workers *(Deferred)*** | `#5`, `#6` | Deferred while public on free GitHub Pages; future upgrade to **Cloudflare Workers with Static Assets** and edge bot/AI-bot content rendering |
| **Phase 4 — Full GitHub Actions CI/CD** | `#7` | Add PR validation workflows, automated `deploy-develop` on merges to `develop`, and gated `deploy-production` releases |
| **Phase 5 — Releases & Quality Gates** | `#8` | Add semantic versioning, automated GitHub Releases, and baseline lint/test CI gates |
