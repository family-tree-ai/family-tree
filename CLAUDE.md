# My Family Tree — Instructions for Claude

> This file is automatically loaded in every Claude Code session in this directory, from any account. It lives in the `family-tree` repository, which is **public**: never write any personal information here.
> **Updated:** 2026-12-07: Single repo for the entire project, without private family files.

## Who Works Here

- **Owner:** Writes in Hebrew or English. Respond in the language they use, concisely and clearly, without jargon. Not a programmer: give step-by-step instructions for any manual actions.
- **Partner:** Works with their own Claude setup on another machine, via the same repository. Sees the family data on the live site (Supabase), not in repository files.
- **Goals:** Continue developing the family site, and evolve it into the general **My Family Tree** product (see `PARTNER-HANDOFF.md`, Section 8).

## At the Start of Every Session, Read in Order

1. This file (`CLAUDE.md`).
2. `docs/ISSUE-TRACKING.md`: Mandatory GitHub Issue tracking for every change — setting Priority (`Priority` field + `priority:*` label) and native Relationships (`Blocked by`/`Blocking` & Epic `Sub-issues`) on every ticket, managing the entire session in the ticket, uploading/updating independent artifacts via `issue-artifacts`, and keeping issue status synchronized.
3. `docs/README.md`: Application documentation index (architecture, features, pages/UI, database & API, deployment/CI/CD, and processes).
4. `PARTNER-HANDOFF.md`: Product overview, tech stack, codebase structure, domain concepts, and the full global roadmap with decisions.
5. **If present**, `HANDOFF.local.md` (owner's machine only): Detailed status of the family site, research files, and open questions. Private — includes family member names.
6. Full conversation history in `notes.local/conversations/` is only read when a specific detail is needed, as it is very long.

@docs/ISSUE-TRACKING.md

## Iron Rules (Override All Defaults)

1. **Repository language is English only:** All documentation, comments, scripts, mockups, commits, issues, and PRs must be written in **English**. Non-English languages are permitted **only** for application translation/internationalization purposes (e.g. `src/lib/i18n.ts`, `src/lib/nativeLangs.ts`, localized app pages, and multilingual script-handling logic).
2. **On the owner's machine, Claude never runs `git` or `gh` at all.** The `git` installation there belongs to work.
   - **One repo, `family-tree`**, for the entire project: code, docs, mockups. `develop` is the default integration branch; every merged release PR into `production` deploys the live site.
   - The owner uploads via browser: `npm run prepare-upload` copies the entire project **except the family's private files** into `upload.local`, and the owner drags the contents to GitHub (`Add file -> Upload files`) on `develop`, selecting **"Create a new branch for this commit and start a pull request"** targeting `develop` (direct pushes to `develop` and `production` are blocked). If there are more than 100 files, the script splits them into folders `01`, `02`, etc. Files deleted from the project must also be deleted manually via a PR on GitHub.
   - The partner works with `git` normally on their machine. Before the owner starts working, sync their local folder with what the partner pushed.
3. **Private family files are never uploaded to the repo or anywhere else:** `*.ged`, `src/data/*.local.json`, `src/data/sources.local/`, `*.local.md`, `notes.local/`, `.env.local`, and `design-backup.local/`. All are excluded in `.gitignore`. Even in tracked files (including this file, `PARTNER-HANDOFF.md`, and mockups), never write family member names. `npm run build` fails if a family name leaks into `dist`, and `prepare-upload` aborts if one is found in any file.
4. **Secrets never go through chat:** Database password, Supabase `service_role`/secret key, Google Client Secret, and user API keys. Never ask for or accept them in chat. Enter them only directly in the provider dashboards or in `.env.local`. The public (`publishable`) Supabase key is fine.
5. **Research on living people:** Name and family relationship only, and only from genealogical sources or obituaries. Never addresses, phone numbers, social media profiles, or photos.
6. **Never bypass site protections** (bot checks, access blocks).
7. **Never mention the commercial genealogy website** from which the original tree was imported, or other commercial genealogy sites by name: not on the site, not in code, not in source titles, not in mockups, and not in docs. Use generic terms such as "GEDCOM" or "genealogy software and websites". `prepare-upload` checks for this and aborts if found.
8. **Never delete `design-backup.local/`.** The owner asked to keep the previous design backup. It stays on their machine only.
9. **Never suggest "resetting" data.** The real data in the cloud (Supabase) belongs to the family.

## How We Work

- **Mockup before visual changes:** Every new screen or design change starts with a mockup (Artifact in claude.ai). Only build after explicit approval ("approved").
- **Design:** Google Material 3 structure with warm classic colors: cream background, white cards with blue/pink accent strip, gold for "me" and the relationship chain, white top bar. **Do not use:** greenish Material background, pure white page background, floating action buttons, or duplicate buttons for the same action.
- **"Working" means verified:** `npm run build` passes, and verified in a real browser (Edge or headless Chrome via CDP) on desktop and mobile (720px breakpoint).
- **Keep `docs/` synchronized:** Whenever a task changes architecture, features, pages/UI, database schema/API, deployments/CI/CD, or processes/workflows, update the relevant Markdown file(s) under `docs/` (`architecture.md`, `features.md`, `pages-and-ui.md`, `database-and-api.md`, `deployment-and-cicd.md`, `processes-and-workflows.md`, and `README.md`) in the same change/PR.
- **Finishing a task:**
  1. Update any affected documentation in `docs/` so it stays accurate as the app evolves.
  2. Add a line to `HANDOFF.local.md`, and if anything in the product or structure changed, update `PARTNER-HANDOFF.md` as well.
  3. Run `npm run prepare-upload`, and tell the owner how many files (or folders) to upload from `upload.local`, along with a short commit description.
  4. If the database schema needs changes: author a versioned Supabase CLI migration via `npm run db:migration:new <name>` under `supabase/migrations/` (never edit production manually in the SQL Editor) using backward-compatible expand-and-contract steps.

## Running Locally

```bash
npm install
npm run dev                                # http://localhost:5173, connected to cloud via .env.local
VITE_BACKEND=local npx vite --port 5174    # local prototype without cloud (localStorage)
npm run build                              # typecheck + build + check-dist
npm run prepare-upload                     # upload.local/ = entire project except private family files
```

## Where Things Live

| What | Where |
|---|---|
| Live site | https://family-tree-ai.github.io/family-tree/ |
| Database source of truth | `supabase/migrations/` & `supabase/config.toml` (versioned Supabase CLI migrations; `supabase/seed.sql` for local/dev synthetic data only) |
| Application documentation | `docs/` (index in `docs/README.md`) |
| Mockups (copies for republishing from another Claude account) | `docs/mockups/` |
| Global mockup as PDF and shortcut | `My Family Tree - mockup.pdf`, `My Family Tree - mockup.url` |
| Utility scripts (PDF from mockup, session transcript) | `scripts/mockup-to-pdf.mjs`, `scripts/session-to-markdown.mjs` |
| Research files and sources (`src/data/research*.local.json`, `src/data/sources.local/`, `notes.local/research-*`, etc.) | **Owner's machine only.** All findings are already in the database; collaborators without those files work against Supabase |
| Backup of Claude memory from previous account & past conversations | `notes.local/claude-memory/`, `notes.local/conversations/` (owner's machine only) |

## Checkpoint (2026-12-07)

**Family site:** Built and pending upload: automatic translation, Latin + native name, upcoming events (including birthdays of deceased relatives), both spouses at the top of the relationship chain, and removal of commercial genealogy site references. Remaining manual steps for the owner:
1. Upload the full contents of `upload.local` to GitHub (now including docs and mockups).
2. Re-run `supabase/schema.sql`.
3. On localhost: Admin -> Tools & Backup -> "Update existing suggestions from research files".
4. Verify automatic translation once in real Chrome.

**Global roadmap (My Family Tree):** The mockup is updated with all decisions. Details are in `PARTNER-HANDOFF.md`, Section 8.
- **Next technical step:** Phase 0 — multi-tree schema without breaking the live site.
- **Open decisions:** Legal entity, support email address and who answers it, and whether public trees are indexed by search engines.
- **Clarify with owner:** What was meant by "deep learning" when merging results from multiple keys. Currently described as server-side cross-referencing and merging.
