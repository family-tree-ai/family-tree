# Release, Hotfix & Rollback Runbook

This runbook documents the end-to-end release lifecycle, Semantic Versioning (SemVer) automation, hotfix process, and rollback procedures for **My Family Tree** (`family-tree-ai/family-tree`).

---

## 1. Semantic Versioning & Conventional Commits

We follow [Semantic Versioning (`vMAJOR.MINOR.PATCH`)](https://semver.org/spec/v2.0.0.html) and [Conventional Commits](https://www.conventionalcommits.org/):

| PR Title / Commit Prefix | SemVer Bump | Example |
|---|---|---|
| `feat!:` / `fix!:` / `BREAKING CHANGE:` | **Major** (`X.0.0`) | `feat(db)!: require tree_id on all records (#22)` |
| `feat:` / `feat(scope):` | **Minor** (`0.X.0`) | `feat(ui): display package.json version in AccountMenu footer (#56)` |
| `fix:` / `perf:` / `refactor:` / `docs:` / `ci:` / `chore:` | **Patch** (`0.0.X`) | `fix(ci): pass --yes to supabase db push (#7)` |
| `release:` | Release PR title | `release: v0.2.0` |

- **Automated Enforcement:** `.github/workflows/ci.yml` validates every Pull Request title against the Conventional Commits format as part of the required `CI` check.
- **Version in UI:** `vite.config.ts` injects `package.json`'s `version` into `__APP_VERSION__`, displayed in the Account Menu footer so the deployed version can be verified at a glance.

---

## 2. Standard Release Lifecycle (`develop` → `production`)

```mermaid
flowchart LR
    Feat["feat/* or fix/* PR"] --> CI["CI: PR title, lint, test, build, privacy, DB lint"]
    CI --> Dev["Merge to develop -> deploy-develop.yml (/dev/)"]
    Dev --> Verify["Verify on /dev/ (desktop + 720px mobile)"]
    Verify --> Prep["npm run release:prepare -> bump package.json + CHANGELOG.md"]
    Prep --> RelPR["Release PR: develop -> production"]
    RelPR --> Approve["Reviewer approval + production Environment gate"]
    Approve --> Prod["deploy-production.yml: DB push + SPA deploy (/) + smoke test"]
    Prod --> Tag["release.yml: annotated tag vX.Y.Z + GitHub Release"]
```

### Step-by-Step Procedure

1. **Merge feature/fix PRs into `develop`:**
   - Every PR must pass the required `CI` workflow (Conventional Commits PR title, `npm run lint`, `npm test`, `npm run build`, `npm run check-privacy`, and local Supabase migration + seed validation).
   - Merging into `develop` triggers `.github/workflows/deploy-develop.yml`, which pushes pending migrations to `family-tree-dev` and deploys the SPA to `https://family-tree-ai.github.io/family-tree/dev/`.
2. **Verify on Dev (`/dev/`):**
   - Smoke-test new features, auth login, and any DB migrations on `/dev/` across desktop and mobile (`720px`).
3. **Prepare the release version & changelog (on a branch targeting `develop`):**
   ```bash
   # Preview the next version and changelog entry without modifying files
   npm run release:prepare -- --dry-run

   # Bump package.json + package-lock.json and prepend the release section to CHANGELOG.md
   npm run release:prepare
   # Or specify an explicit bump/version: npm run release:prepare -- minor | patch | 0.2.0
   ```
   - Review the generated `CHANGELOG.md` entry, commit (`chore(release): prepare vX.Y.Z`), and merge into `develop` via PR.
4. **Open a Release PR from `develop` → `production`:**
   - Use a Conventional Commits title such as `release: v0.2.0`.
   - Wait for `CI` to pass and obtain **1 approving review** (enforced by `Protect production`).
5. **Merge and approve Production Deployment:**
   - Merging the Release PR into `production` triggers `.github/workflows/deploy-production.yml`.
   - Approve the deployment in the `production` GitHub Environment gate (**Required Reviewers**).
   - The workflow runs `supabase db push` against `family-tree-prod` (never seeds), builds the SPA with production variables, publishes to `gh-pages` root `/` (preserving `/dev/`), and runs the post-deploy smoke test on `/` and `/privacy.html`.
6. **Automated Tagging & GitHub Release:**
   - Immediately after `Deploy Production` succeeds on `production`, `.github/workflows/release.yml` runs automatically:
     - Reads `version` from `package.json`.
     - Creates and pushes the annotated Git tag `v<version>` (e.g., `v0.2.0`) if it does not already exist.
     - Publishes a **GitHub Release** for `v<version>` combining the matching `CHANGELOG.md` section with auto-generated release notes (configured in `.github/release.yml`).
7. **Post-Release Verification:**
   - Confirm the new version appears in the Account Menu footer at `https://family-tree-ai.github.io/family-tree/`.
   - Confirm the new GitHub Release and annotated tag exist under **Releases**.

---

## 3. Hotfix Flow (`hotfix/*` → `production` → `develop`)

Use the hotfix flow only for urgent production defects that cannot wait for the next regular `develop` release:

1. Create a worktree and branch directly from `origin/production`:
   ```bash
   git fetch origin production
   git worktree add ../family-tree-hotfix -b hotfix/<issue-number>-<short-slug> origin/production
   ```
2. Implement the minimal fix and add a regression test.
3. Bump the patch version and update `CHANGELOG.md`:
   ```bash
   npm run release:prepare -- patch
   ```
4. Open a Pull Request targeting **`production`** (title: `fix(scope): ... (#<issue-number>)`).
5. Once `CI` passes and a reviewer approves, merge into `production` and approve the `production` environment deployment. `release.yml` automatically tags and publishes the patch release (`vX.Y.(Z+1)`).
6. **Back-merge `production` into `develop` immediately:**
   - Open a PR from `production` → `develop` (title: `chore(release): back-merge hotfix vX.Y.Z into develop`) so `develop` never drifts behind `production`.

---

## 4. Rollback Procedure

### A. Current Hosting: GitHub Pages (`gh-pages`)

Choose one of two rollback methods depending on urgency:

#### Option 1 — Fast Rollback via `workflow_dispatch` (Recommended for immediate mitigation)
1. Identify the last known-good release tag (e.g., `v0.1.0`) under **GitHub → Releases** or `git tag -l 'v*'`.
2. Open **GitHub → Actions → Deploy Production → Run workflow**.
3. Set the **`ref`** input to the known-good tag (e.g., `v0.1.0`) and click **Run workflow**.
4. Approve the `production` GitHub Environment gate.
5. Verify `https://family-tree-ai.github.io/family-tree/` serves the previous version.
   - Note: `release.yml` checks whether `v<version>` already exists and automatically skips creating a duplicate tag/release during a rollback re-deploy.
6. Follow up with a revert PR on `production` (and `develop`) so the next push to `production` does not re-introduce the broken commit.

#### Option 2 — Git Revert PR on `production`
1. Create a revert branch from `origin/production`, run `git revert <bad-commit-sha>`, bump the patch version (`npm run release:prepare -- patch`), and open a PR targeting `production` (`revert: ...`).
2. Merge and approve the `production` deployment, then back-merge into `develop`.

### B. Database Migration Rollback Policy (Expand-and-Contract)

Database migrations in `supabase/migrations/` are **forward-only** (`supabase db push` does not run down-migrations automatically). To ensure rolling back frontend code **never** breaks the live database:

- **Expand first:** Add new nullable columns, tables, or backward-compatible RPC signatures in Release `N`.
- **Migrate traffic:** Update frontend code to read/write the new schema in Release `N` or `N+1`.
- **Contract later:** Only drop legacy columns, tables, or old RPC signatures in a subsequent release (`N+1` or `N+2`) after the previous frontend version is no longer a rollback target.
- If a migration introduces a bug, ship a **new forward migration** (`npm run db:migration:new fix_...`) rather than editing or deleting an already-applied migration file.

### C. Future Hosting: Cloudflare Workers *(Once `#5` Is Adopted)*

Once Cloudflare Workers with Static Assets replaces GitHub Pages (`#5`), frontend rollbacks become near-instant:

```bash
npx wrangler rollback --env production
```

The same expand-and-contract database migration policy continues to apply.
