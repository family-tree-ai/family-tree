# My Family Tree — Partner Handoff Document

> **Audience:** The partner continuing work on the project, and their Claude coding agent.
> **Claude:** Read this entire file before doing anything. The Iron Rules in Section 2 override all defaults. Next to this file is `CLAUDE.md`, which is loaded automatically in every session and points here. This repository is **public**: never write family member names here.
> **Updated:** 2026-12-05, upon moving to a new Claude account and collaborating with a partner.

---

## 0. Getting Started

1. **The code:** Everything is in the `family-tree` repository: the source code, these docs, and the mockups (`docs/mockups/`). The owner adds you as a collaborator (`Settings -> Collaborators -> Add people`), and then you clone the repo.
2. **What is NOT in the repo:** Private family files (the GEDCOM tree, research files, saved sources, notes, and previous Claude conversations). They remain on the owner's computer. All people and findings are visible in the live app, which runs against Supabase.
3. **Claude:** Open Claude Code in the project directory. It reads `CLAUDE.md` automatically, which directs it here.
4. **Running locally:** Run `npm install`, create `.env.local` from `.env.example` with the Supabase URL and publishable key (the owner will share these; they are public values), then run `npm run dev`. Sign in with Google, and the owner will approve you under `Admin -> Users`.
5. **Supabase:** For dashboard access, the owner invites you under `Organization -> Team -> Invite`. That project holds the live family database, so Phase 0 of the general product should be built on a separate Supabase project for testing.
6. **Collaboration workflow:** On the owner's computer there is no `git`, and they upload via the browser (`npm run prepare-upload`). Always `git pull` before starting work and coordinate on who is editing what to avoid concurrent edits to the same file. Every push to `main` deploys the live site.

---

## 1. What This Project Is

- **Today:** A private family tree website live on GitHub Pages: https://family-tree-ai.github.io/family-tree/ . Data lives in Supabase. Roughly 80 people were imported from a GEDCOM file, plus hundreds of approved research findings.
- **Direction:** **My Family Tree** (working title) — the same product, open to any family worldwide: sign up, build a tree, invite relatives, let anyone run AI research using their own personal API keys, and have the system search in the background for connections between trees of different families. Free product, with email support.
- **Mockup + full plan:** https://claude.ai/artifact/2nb6o2f7kgDqqXnsfvEbvn — **private** (ask the owner to share via the Share menu). Eight screens: Landing, Sign in, Start, Tree, Family & Permissions, Research, Connections, and the full Plan tab.

## 2. Iron Rules

1. **Private family data is never uploaded anywhere:** `*.ged`, `src/data/*.local.json`, `src/data/sources.local/`, `.env.local`, `*.local.md`, `notes.local/`, `upload.local/`, `design-backup.local/`. All are gitignored. `npm run build` fails if a family name leaks into `dist` (`scripts/check-dist.mjs`).
2. **Secrets never go through chat:** No database password, no Supabase `service_role`/secret key, no Google Client Secret, no user API keys. Enter them only in the provider dashboards directly. The Supabase public (`publishable`) key is allowed.
3. **Research on living people:** Name and family relationship only, and only from genealogical sources or obituaries. No addresses, phone numbers, social media profiles, or photos of living people.
4. **Never bypass website protections** (bot checks, blocks). If a site blocks access, save the link and allow an admin to attach a copy manually.
5. **Never mention the commercial genealogy website** from which the original tree was imported, or other commercial genealogy sites by name: not on the site, in code, in source titles, in mockups, or in docs. Say "GEDCOM" or "genealogy software and websites".
6. **Never run `git` on the owner's machine** (the `git` installation there is for work). Uploads there are manual (Section 5). On your machine, coordinate with the owner before pushing to the repo.
7. **Repository language is English only:** All documentation, comments, scripts, mockups, commits, issues, and PRs must be in English. Other languages are only for application translation/i18n purposes.

## 3. How We Work

- **Language:** Repository docs and code are in English. In conversation, reply in the language the user writes in, concisely and clearly, without jargon.
- **Mockup before visual changes:** Every design change or new screen starts as a mockup Artifact in claude.ai, waiting for explicit approval ("approved" / "DO THIS") before implementation.
- **Design:** Google Material 3 structure with warm classic colors: cream background, white cards with blue (male) / pink (female) accent strip, gold for "me", counts, and relationship chain, green for selection. **Do not use:** greenish Material background, pure white page background, floating action buttons, or unnecessary buttons.
- **"Working" means verified:** `npm run build` passes, and verified in a real browser (Edge/Chrome headless via CDP) on desktop and mobile (720px breakpoint).
- **Finishing a task:** Update the handoff doc, run `npm run prepare-upload`, and tell the owner how many files to upload and whether any new `supabase/migrations/` files were added.

## 4. Tech Stack & Architecture

Vite + React 18 + TypeScript, Supabase (Google Auth, Postgres with RLS, Storage), `d3-zoom` for the tree, Leaflet for the map. No UI component library — custom CSS.

| File / Directory | Purpose |
|---|---|
| `src/App.tsx` | App state, URL-based routing (`urlState`), side sheet, admin |
| `src/types.ts` | `Person`, `Union`, `FamilyData`, `Finding`, `Evidence`, `DecisionRecord` |
| `src/lib/graph.ts` | Relationships: parents, children, spouses, siblings, `chain` (relationship chain), `chainTops` |
| `src/lib/layout.ts`, `joinLayout.ts`, `fullLayout.ts` | Hourglass tree layout, joined tree in wide view, full chart for export |
| `src/lib/i18n.ts` | All UI translations (Hebrew / English / French), names, dates (including Hebrew calendar), kinship terms |
| `src/lib/score.ts` | Confidence percentage score for research findings |
| `src/lib/ops.ts` | Data operations: adding a relative, applying a finding, attaching a source copy |
| `src/lib/translate.tsx` | In-browser automatic translation (Chrome Translator API) |
| `src/lib/nativeLangs.ts` | 74 languages for native names (e.g., "Hebrew - <native name>") |
| `src/lib/exporter.ts`, `zip.ts` | ZIP export (SVG, per-person page, GEDCOM) |
| `src/components/TreeView.tsx` | Tree canvas, zoom, wide view, gold relationship chain |
| `src/components/PersonSheet.tsx` | Person details panel (side sheet on desktop, bottom sheet on mobile) |
| `src/components/PersonForm.tsx` | Edit form: Latin name + native name, events, additional details |
| `src/components/ReviewPage.tsx`, `ResearchTree.tsx`, `PersonReview.tsx` | Research finding review: list, proposal tree, tab in person sheet |
| `src/components/AdminPage.tsx`, `UsersAdmin.tsx`, `SuggestionsList.tsx` | Admin: users, change suggestions, tools & backup |
| `src/data/cloudStore.ts` / `store.ts` | Supabase data access / local prototype (`localStorage`) |
| `src/material.css`, `src/styles.css` | Styling. At the bottom of `material.css` is the "Classic colours" block |
| `supabase/migrations/` | **Database source of truth**: versioned Supabase CLI migrations (tables, RLS, functions, Storage) |
| `scripts/` | GEDCOM import, dist check, upload preparation, geocoding |

## 5. Running & Deploying

```bash
npm install
cp .env.example .env.local                # fill in Supabase URL and publishable key (public key)
npm run dev                               # http://localhost:5173, connected to cloud
VITE_BACKEND=local npx vite --port 5174   # local prototype without cloud (localStorage)
npm run build                             # typecheck + build + check-dist
npm run prepare-upload                    # creates upload.local/ with safe files only
```

- **Private family files are not in the repo.** Without cloud config, the local prototype starts with an empty tree. For testing, create `src/data/family.local.json` with a **synthetic** family matching `FamilyData` in `types.ts` (gitignored).
- **Current deployment:** Merging PRs into `develop` runs `.github/workflows/deploy-develop.yml` (publishes to `/dev/` on `gh-pages`); merging a release PR into `production` runs `.github/workflows/deploy-production.yml` (publishes to `/` on `gh-pages` after approval).
- **Database changes:** Author a versioned Supabase CLI migration via `npm run db:migration:new <name>` under `supabase/migrations/` (never edit production manually in the SQL Editor).

## 6. Domain Concepts

- **Latin name / Native name:** `firstName`, `lastName`, etc. = Latin script. Fields with the `He` suffix (`firstNameHe`, `lastNameHe`, `middleNameHe`, `nicknameHe`, `marriedNameHe`) = **the native name in any language**, with the language stored in `nativeLang` (empty = Hebrew; keys were kept unchanged to avoid data migration). The tree displays the native name when it matches the viewer's language, otherwise the Latin name (`prefersNative` in `i18n.ts`).
- **Finding:** A research proposal with `evidence` from which a confidence percentage is computed (80%+ strong, 55–79 review, below 55 weak), source quote, saved copy, and "proposed / approved / rejected by" with date.
- **Suggestion:** A change requested by a family member; approved by an admin.
- **Current roles:** `guest` (sees full details of deceased people only), `pending` (names only), `member` (can suggest changes), `admin` (can edit and approve). Enforced via RLS.
- **Wide view & relationship chain:** Selecting a person does not shift the whole tree; their branch is joined around the current view, and the relationship chain between you and them is highlighted in gold, including both spouses at the top.
- **Upcoming events:** Bell in the top bar showing birthdays, memorials (Hebrew calendar by default), and anniversaries, plus a "Today" banner above the tree. Logic in `src/lib/events.ts`, UI in `src/components/EventsBell.tsx`.
- **Automatic translation:** Free text (biography, details, document titles, notes) is translated in-browser to the viewer's language, with a "Show original" toggle. Names, places, and dates are not translated. Translations are never persisted.

## 7. Family Site Status — Open Items

- Upload the latest `upload.local` to GitHub: translation, native names, upcoming events, both spouses at the top of the chain, removal of commercial genealogy site references, and docs/mockups.
- **Run `supabase/schema.sql`** — "proposed/approved by" columns, hiding source copies from guests, and exposing `nativeLang` to guests.
- In Tools & Backup on localhost: run "Update existing suggestions from research files" and "Attach source copies to already-approved suggestions".
- Test automatic translation once in real Chrome (only tested with a mocked translator so far).

## 8. Global Roadmap

**Decisions already made (Nov 29, updated Dec 5):**
- Working title: **My Family Tree**.
- **Ten UI languages** via a single language picker (without repeating the language list across the site): English, Hebrew, French, Spanish, Portuguese, German, Russian, Arabic, Japanese, Chinese — including RTL support.
- **Free, email support, no commercial billing model.** No subscriptions, credits, or billing through us. All AI research runs on personal API keys: **Anthropic, OpenAI, or Google Gemini**, configured under `Settings -> AI research keys` (encrypted, used server-side only for the user's runs; each provider bills the user directly). **No spending cap and no cost estimate** on our side (removed from the research screen on Dec 5).
- **Three roles only:** Viewer (sees the entire tree), Editor (Viewer + direct editing + **approving proposals, including their own**), Owner (Editor + managing people and roles, **setting tree visibility private or public**, and deleting the tree). Multiple owners allowed, never fewer than one. No complex approval rules.
- **Any user, in any role, can run research, even when the tree only contains themselves** (no minimum generation requirement). Results are **private proposals** visible only to the user who ran the research; anything they submit becomes a **standard proposal** that any Editor can approve, including themselves if they are an Editor (admins follow the same flow). Started from a person in the tree (**Research** tab in the person sheet) or from the Research page.
- **Multiple keys together:** The user selects one or more keys per run (default configured in Settings). Each model researches independently, and the server cross-references and merges results: matched by person + field + value, higher confidence when models agree ("both models"), and conflicts shown side by side.
- **Gemini:** Signing in with Google alone does not give the site an API key. In the mockup: "Connect Gemini" opens Google AI Studio so the user creates a key in one click and pastes it. OAuth against user quota is unclear (the scope is marked deprecated) — **verify with Google before building**.

**Plan recommendations:**
- **One tree per family:** `tree_id` on every row, RLS scoped by tree and role. The original family tree becomes Tree #1.
- **Public tree:** The owner chooses Private (invited members only) or Public (anyone with the link sees deceased individuals; living people remain visible only to invited family).
- **Invites:** Link via WhatsApp / email / QR code.
- **Research engine:** One run format, three engines, always using the user's keys. Claude: Managed Agents (agent created in the user's account), Claude Opus 5.5 plans and Claude Haiku 5.5 reads pages, web search + web fetch. OpenAI and Gemini: our own loop using each provider's search. One shared merge step for all results.
- **Cross-tree connections:** Nightly job comparing deceased individuals only (names across scripts and transliterations, dates, places, parents); borderline matches reviewed by Claude Haiku 5.5 via Batch API. **Trees connect only with consent from both owners**, reversible at any time, living people never exposed.
- **User cost:** Billing and limits live in the user's account at each provider. The Settings keys screen shows how much each key has spent so far, and active run cards show a running "spent so far" counter. During beta we will measure real cost per person.
- **Phases:** Phase 0 Foundations (multi-tree schema, private accounts and storage) -> Phase 1 Closed Beta (sign-up, invites, 3 roles, research with personal Claude & OpenAI keys, 10–20 families) -> Phase 2 Cross-tree connection engine, Gemini, multi-model merge, cost-per-person measurement -> Phase 3 Public launch, PWA.

**Open decisions:** Legal entity holding the product (Terms of Service & Privacy Policy); support email address and who handles it; whether public trees are indexed by search engines.

**Next technical step (Phase 0):** Design multi-tree schema in `schema.sql` — tables `trees`, `tree_members (tree_id, user_id, role: viewer | editor | owner)`, `trees.visibility` (`private` / `public`), `research_runs` (with selected providers list) and `research_proposals` (private to the runner, with agreeing model count), `user_api_keys` (`anthropic` / `openai` / `gemini`, encrypted in Vault), `tree_invites`; add `tree_id` to `people`, `unions`, `findings`, `suggestions`, `finding_decisions`, and Storage files; role-based RLS policies; and migrate the existing tree to Tree #1 without breaking the live site.

## 9. Mockups (All Private — Ask Owner to Share)

The mockups belong to the owner's previous Claude account. From another account they are view-only once shared. To modify a mockup from a new account, republish it from the local copy in `docs/mockups/`.

- Global roadmap: https://claude.ai/artifact/2nb6o2f7kgDqqXnsfvEbvn
- Upcoming events (built): https://claude.ai/artifact/QQetTEr8sabPs7e7G1CggG
- Latin & native names (built): https://claude.ai/artifact/TzfofGoN4wccz1S9QW9diJ
- Automatic translation (built): https://claude.ai/artifact/SQMym2WU1G8XZohQYhCyW6
- Wide view & relationship chain (built): https://claude.ai/artifact/HKLgNCpVrL4X87SPJXomAK
- Design canvas (Material + classic colors): https://claude.ai/artifact/F5675xLDKazoD3EcNeswP7

## 10. Additional Documents

- **In the repo:** `README.md` (running locally and GEDCOM import), `SETUP.md` (Google + Supabase setup, permissions, sign-up matching).
- **In the repo:** `docs/mockups/` (mockup copies), `My Family Tree - mockup.pdf`.
- **Owner's machine only (private, includes family member names):** `HANDOFF.local.md` (detailed family site status), `notes.local/` (research materials, full Claude conversations, Claude memory backup).
- **Open question for the owner:** What was meant by "deep learning" for merging results from multiple keys. Currently described as server-side cross-referencing and merging, without training a model.
