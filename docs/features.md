# Features & Domain Concepts

This document inventories every user-facing and administrative feature currently built in **My Family Tree**, along with key domain concepts and the planned global product roadmap.

## Core Family Tree Features

### 1. Viewer-Centered Interactive Tree (`TreeView.tsx`, `layout.ts`, `joinLayout.ts`)
- **Hourglass Layout:** Centers the tree around the signed-in user (or the family's designated home person for guests), showing ancestors above and descendants below.
- **Generation & Side Filtering:** Users can filter by lineage side (`all`, `father`, `mother`) and control ancestor generations (`up`, default `3` or `all`) and descendant generations (`down`, default `2` or `all`).
- **Pan & Zoom:** Powered by `d3-zoom` with smooth touch and mouse navigation, plus quick recenter/fit controls.
- **Wide View (`keepView`) & Relationship Chain:**
  - When Wide View is enabled, clicking any person joins their branch around the current view without shifting the whole tree.
  - The shortest kinship chain from the viewer ("me") to the selected person is highlighted in **gold**, including **both spouses** at the top of the chain (`chainTops` in `src/lib/graph.ts`).
  - An optional **Dim others** (`dimOthers`) toggle fades out cards not on the active relationship chain.
- **Overview Mode (Sample Tree & Unlinked Accounts):** Unlinked accounts (`viewer`/`pending`) and the interactive sample tree initially see the whole tree zoomed out without a highlighted focus until they select someone.

### 2. Kinship & Relationship Pathfinding (`src/lib/graph.ts`, `src/lib/relation.ts`)
- Builds an in-memory graph (`FamilyGraph`) of parents, children, spouses/partners, and siblings from `people` and `unions`.
- `RelationFinder` computes the exact genealogical relationship between the viewer and every person in the tree (e.g., parents, grandparents, aunts/uncles, cousins, in-laws) and renders localized kinship labels in Hebrew, English, and French (`src/lib/i18n.ts`).

### 3. Search (`SearchBox.tsx`)
- Instant client-side search across Latin names, native-script names, middle names, nicknames, and married names.
- Displays each match with their relationship to the viewer and jumps directly to their card in the tree.

### 4. Person Details, Editing & Relatives (`PersonPanel.tsx`, `PersonSheet.tsx`, `PersonForm.tsx`, `UnionForm.tsx`)
- **Life Events:** Birth, death (with optional cause), burial, and marriage/divorce events, supporting partial dates (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`) and qualifiers (`about`, `before`, `after`).
- **Dual-Script Names (Latin + Native):**
  - Latin fields: `firstName`, `lastName` (birth surname), `middleName`, `nickname`, `marriedName`.
  - Native-script fields: `firstNameHe`, `lastNameHe`, `middleNameHe`, `nicknameHe`, `marriedNameHe` (field keys retain the `He` suffix for backward compatibility), paired with `nativeLang` (74 supported languages in `src/lib/nativeLangs.ts`, defaulting to Hebrew when empty).
  - The UI automatically shows the native name when it matches the viewer's language and falls back to the Latin name otherwise (`prefersNative` in `src/lib/i18n.ts`).
- **Biography & Custom Facts:** Free-text biography (`bio`) and structured key-value `facts`.
- **Documents & Photos Gallery (`Documents.tsx`):** Attach, view, and download photos, PDFs, and archival records per person (`documents: PersonDoc[]`), with optional titles and archival source URLs. Research source copies (`fromSource: true`) are hidden from guests.
- **Adding & Editing Relatives (`src/lib/ops.ts`):** Add a parent (up to 2), partner, child, or sibling directly from any person's panel, edit union details (married/partners, marriage date/place, divorce status/date/place), or delete a person/union.
- **Role-Aware Editing:**
  - **Admins** apply edits directly to Supabase.
  - **Members** use the same edit forms, which compute a structured diff (`src/lib/diff.ts`) and submit a **Suggestion** for admin approval.

### 5. Upcoming Family Events (`src/lib/events.ts`, `EventsBell.tsx`)
- Tracks upcoming **birthdays** (for both living and deceased relatives), **memorial days / yahrzeits** (supporting the Hebrew calendar by default as well as Gregorian dates), and **wedding anniversaries**.
- Surfaced in two places:
  - A **Bell menu** in the top bar listing upcoming events.
  - A **Today strip** banner above the tree when an event occurs today.

### 6. Interactive Places Map (`MapView.tsx`, `src/lib/places.ts`, `src/data/placeCache.ts`)
- Plots family life events (`birth`, `death`, `burial`, `marriage`) on a Leaflet map with color-coded markers.
- Filters by event kind (`mk`) and lineage side, with an optional toggle (`mr`) to draw curved migration/journey arcs connecting a person's life events across locations.
- Clicking a marker lists everyone with an event at that location and links back to their person sheet.

### 7. Internationalization & In-Browser Auto-Translation (`src/lib/i18n.ts`, `src/lib/translate.tsx`)
- **UI Languages:** Full interface localization in **Hebrew** (RTL), **English** (LTR), and **French** (LTR), including Hebrew calendar date formatting and localized kinship terminology.
- **Automatic Free-Text Translation:** Uses the browser's built-in Chrome Translator API (when supported) to translate free text (biographies, facts, document titles, research notes) into the viewer's language on the fly.
  - Never translates personal names, places, or dates.
  - Includes a "Show original" toggle and a per-browser preference (`autoTranslate`).
  - Translations are transient and never persisted to the database.

### 8. Export, Full Backup & Restore (`ExportDialog.tsx`, `src/lib/backup.ts`, `src/lib/exporter.ts`, `src/lib/zip.ts`, `src/lib/fullLayout.ts`)
- Available to signed-in family members (`editor`/`member` and `owner`/`admin`; disabled for `guest`, `viewer`, and `pending`).
- Displays a localized **"use at your own risk — download regular full backups"** notice and tracks the latest backup timestamp in browser preferences.
- **Full Backup & Restore (`src/lib/backup.ts`, Issue `#38`):**
  - One-click **Full Backup ZIP** containing a standard **GEDCOM 5.5.1** file (`tree.ged`) with immutable unique person IDs (`@I_<person_id>@` / `_UID`), companion **`metadata.json`** preserving native-script names, `nativeLang`, custom facts, document metadata, and research records, plus all portraits and documents organized under `media/photos/<person_id>/` and `media/docs/<person_id>/`.
  - One-click **Restore from Backup ZIP** (for editors and owners): validates archive structure and GEDCOM markers, displays a pre-import summary (people, unions, photos, documents, warnings), uploads all media to the target tree's `tree_id`-scoped Storage, and re-links every asset strictly by unique `person_id` (never by name, preventing collisions for duplicate-named relatives).
- **Custom Scoped Export (`src/lib/exporter.ts`):** Generates a client-side **ZIP archive** containing a full-tree **SVG chart** (`fullLayout.ts`), standalone HTML/text pages per person, and optional GEDCOM.

### 9. Research Findings, Cloud AI Research & Multi-Model Merging (`ReviewPage.tsx`, `ResearchTree.tsx`, `ResearchRunnerModal.tsx`, `src/lib/score.ts`, `src/lib/researchEngine.ts`, `src/lib/proposalMerge.ts`)
- **Cloud AI Research Engine (Issues `#26`, `#27`):** Any signed-in tree member can launch cloud research runs using their personal Vault-encrypted **Anthropic (Claude)**, **OpenAI (GPT)**, and/or **Google Gemini** (with Google Search grounding) API keys. Living individuals are strictly filtered out before any query leaves the tree. Results land as private `research_proposals` (cross-checked and merged across models by `(person, field, value)` with confidence boost on agreement and side-by-side comparison on conflict) before optional conversion into tree suggestions.
- **Findings (`Finding`):** Structured proposals from genealogical research (`type: 'field'` for updates like dates, places, bios, facts, photos, documents; or `type: 'newPerson'` for newly discovered relatives).
- **Evidence-Based Confidence Score (`scoreOf` in `src/lib/score.ts`):** Computes a percentage score between `3%` and `98%`:
  - Base score by source kind: `record` (45), `grave` (42), `publication` (30), `family` (28), `tree` (20), `inference` (5).
  - Identity match bonuses: `name` (+12), `dates` (+10), `place` (+5), `relatives` (+5 each, up to +10).
  - Verification & corroboration: `stated` or `checkedBy` (+12), `corroborated` (+8 each, up to +16).
  - Penalties: `unclear` (-15), `conflicts` (-15).
  - Bands: **80%+** = Strong (`high`), **55–79%** = Review (`medium`), **<55%** = Weak (`low`).
- **Admin Review Workflows:**
  - Review findings in a filterable list (`ReviewPage.tsx`), on an interactive visual **Research Tree** (`ResearchTree.tsx`), or inline inside a person's **Review** tab (`PersonReview.tsx`).
  - Approve or reject findings with undo support (`DecisionRecord` stores `personBefore` and `createdIds`), plus attribution (`addedBy`/`addedAt`, `decidedBy`/`decidedAt`).
  - Approving a finding with a `sourceCopy` automatically attaches the saved source document to the person's documents (`fromSource: true`).

### 10. Administration & User Management (`AdminPage.tsx`, `UsersAdmin.tsx`, `SuggestionsList.tsx`)
- **Member Suggestions Queue:** Review, inspect diffs, approve (applying changes to `people`/`unions`), or reject changes submitted by family members.
- **User & Role Management:** Invite new users by email as a read-only `viewer` (not linked to a person), `member`, or `admin` (with optional linked person card for `member`/`admin`) into a **Pending Users** table that automatically activates and clears each invite on the user's first Google sign-in; view all registered Google accounts, inspect registration claims, link/unlink accounts to a person card (`admin_link`), approve `pending` accounts to `member`, and manage `viewer`/`member`/`admin` roles (enforcing at least one admin via database trigger).
- **Admin Tools & Backup:** Upload new local research findings to the cloud, update existing cloud findings with improved local metadata/quotes/copies, attach missing source copies to already-approved findings, clean up leftover Storage files from rejected findings, download a JSON backup, and run one-time local-to-cloud migration when the cloud tree is empty.
- **GDPR Privacy, Legal & Self-Service Controls (`#31`):** Bilingual Terms of Service (`public/terms.html`) and GDPR Privacy Policy (`public/privacy.html`, minimum age 16+) linked from Sign-In and Settings; resolved governance & visibility decisions in [`docs/product-decisions.md`](product-decisions.md); **Settings → Privacy & data** self-service full tree export (GEDCOM/ZIP), owner-only privacy & living-data access log, owner-only permanent tree deletion, and permanent account erasure with Storage and Vault API key cascade.
- **Self-Service Sign-Up, 3-Step Onboarding & Browser GEDCOM Import (`#23`, `#80`, `#97`):** Sign-In via **Google OAuth** only (**Continue as guest** removed from the sign-in screen; visitors can still explore the interactive fictional sample tree from the public landing page); personalized inviter banner (inviter initials/name, tree name, person count) on `#join/<code>` links; **Who sees what** privacy explainer cards; 3-step onboarding wizard ("You → Your parents → Grandparents") with live SVG mini-tree preview, Skip for now, and immediate AI research launch; browser GEDCOM importer (`src/lib/gedcomImport.ts`) supporting UTF-8, Windows-1255 (Hebrew), ANSEL diacritics, custom tags (`_MARNM`, `_HEB`, `_UID`), and preview-before-import validation.
- **Public Landing Page, Interactive Sample Tree & 10-Language Localization (`#29`):** Public landing page (`LandingPage.tsx`) with header nav, single 10-language picker, hero CTAs, trust pills, cross-tree connection SVG diagram, 4-step overview, sourced finding proof card, 3-role privacy summary, and BYOK free-tier section; interactive fictional sample tree (`src/data/sampleTree.ts`) explorable without signing in; full 10-language localization (`en`, `he`, `fr`, `es`, `pt`, `de`, `ru`, `ar`, `ja`, `zh`) with RTL layout mirroring for both Hebrew (`he`) and Arabic (`ar`).
- **Nightly Cross-Tree Connection Finder & Mutual-Consent Tree Linking (`#28`):** Multi-script phonetic & transliteration matching engine (`src/lib/connectionMatcher.ts`, `supabase/functions/connection-finder/index.ts`, `.github/workflows/nightly-connection-finder.yml`) comparing strictly deceased ancestors across trees (Latin, Hebrew, Arabic, Cyrillic, dates, places, deceased spouses/parents/children) with optional Claude Haiku Batch API verification for close calls (`55–79%`); **Connect** review screen (`ConnectionsView.tsx`) with side-by-side comparison cards, confidence badge, "Why we think so" breakdown, mutual-consent rules, "Yes, ask the family" / "Not the same person" / reversible "Disconnect" actions, owner email notifications (`connection_notifications` via Resend respecting `notification_prefs.connection_match`), and seamless deceased-only branch merging (`src/lib/connectedTrees.ts`) into `TreeView` with gold relationship chain highlighting across shared ancestors.
- **AI File Upload & Smart Proposal Assistant (`#86`):** Signed-in tree members can upload single or batch family files (JPG, PNG, WebP, PDF, TXT) from the **Upload & AI** workspace (`AiFileUploadView.tsx`) or from any person's **Docs** tab (pre-biasing analysis toward that branch). Files are validated against per-tree upload quotas and held in private, `tree_id` + user-scoped temporary staging (`upload_staging` bucket) while the `analyze-upload` Edge Function sends each file + a strictly privacy-filtered tree context summary (names, sex, and links only for living individuals) to the user's Vault-encrypted personal BYOK AI key (Anthropic, OpenAI, or Google Gemini). Strictly **propose-only**: nothing is written to the tree or permanent Storage until the user reviews extracted clues, optionally overrides target person(s), addition mode (Document, Profile Portrait with before/after comparison, Portrait + Document, or Multi-person Document), editable document titles, field diffs, or proposed new relatives, and explicitly confirms. Owners & Editors apply directly with one-click undo; non-editor members convert confirmed proposals into standard tree `suggestions`; discarding purges staged files immediately.
- **AI Calls Log & Live Status Inspector (`#103`, `AiCallsLogPanel.tsx`, `ActiveAiCallsPill.tsx`, `src/lib/aiCallLogs.ts`):** Every BYOK AI provider call made on a user's behalf by `research-worker` or `analyze-upload` is recorded in `public.ai_call_logs` (strictly per-user RLS) and surfaced in **Settings → AI Calls** plus an unobtrusive inline top-bar **`AI calls active`** pill (zero FABs) whenever calls are `queued`, `in_progress`, or `retrying`. Users can monitor live stage text, elapsed timers, retry attempts, and stop active research runs, or inspect completed/failed calls (lifecycle timeline, provider, model, masked Vault key hint, token counts, estimated USD spend, and structured prompt-free **"What Data Was Shared"** privacy metadata). Internal system prompts, template bodies, and raw request payloads are strictly never stored or exposed.
- **Mobile PWA Support, Transactional Emails & Optional Public Memorial Pages (`#30`):**
  - **Installable PWA (`public/manifest.webmanifest`, `public/sw.js`, `public/icons/`, `src/lib/pwa.ts`):** Standalone mobile/desktop installability with 192px, 512px, maskable 512px, and 180px iOS touch icons, relative-scoped (`./`) service worker caching static app shell assets while strictly bypassing Supabase API/Auth/Storage requests, and unobtrusive install controls in the Landing Page and Settings (with iOS Safari "Add to Home Screen" instructions).
  - **Transactional Email Delivery (`supabase/functions/_shared/email.ts`, `docs/email-setup.md`):** Unified Resend delivery helper with HTML + plain-text templates, safe escaping, `Reply-To` support email, non-PII `email_delivery_logs` telemetry, research run completion emails (`research-worker`, respecting `notification_prefs.research_completed`), cross-tree connection alerts (`connection-finder`, respecting `notification_prefs.connection_match`), configurable `VITE_SUPPORT_EMAIL` links (`Support by email`), and a complete SPF/DKIM/DMARC + Supabase Auth Custom SMTP runbook for magic links (no email invites).
  - **Optional Public Memorial Pages (`MemorialPage.tsx`, `src/lib/memorial.ts`, `public.memorial_pages`):** Tree editors/owners can explicitly publish or unpublish a shareable biographical memorial page (`#memorial/<treeId>/<personId>`) with an optional family tribute for any **deceased** ancestor. Enforced server-side in PostgreSQL (`publish_memorial_page`, `get_public_memorial`): living individuals can never be published, `fromSource` research scans are stripped, and related family lists strictly include deceased relatives only (zero living-relative exposure).
- **Search Engine & AI Bot Edge Content (`#6`, `src/worker.ts`, `src/worker/publicTree.ts`, `src/worker/renderers.ts`):**
  - Exposes crawlable, structured representations of public deceased-only tree content directly at the Cloudflare Worker edge alongside the interactive Vite React SPA: `/robots.txt` (environment-aware), `/sitemap.xml`, `/llms.txt`, `/llms-full.txt`, `/person/:id` (semantic HTML with Open Graph metadata, Schema.org `Person` JSON-LD, and graceful human-browser handoff into `/#p=:id`), `/person/:id.md` (token-efficient Markdown profile), and a semantic HTML overview on `/` for search/AI bot user-agents (`Vary: User-Agent`).
  - Fetches data exclusively via Supabase's `guest_tree()` RPC using the public publishable key (never `service_role`), enforces strict deceased-only + non-`fromSource` sanitization, caches production `200` responses via Cloudflare Cache API (`s-maxage` + `stale-while-revalidate`), and blocks indexing on `develop` (`Disallow: /` + `X-Robots-Tag: noindex, nofollow`).

---

## Global Product Roadmap ("My Family Tree")

The project is evolving from a single-family site into a free, multi-family global platform (see `PARTNER-HANDOFF.md` Section 8 for full decisions):

- **Phase 0 — Multi-Tree Foundations:** Introduce `tree_id` across all tables and Storage, add `trees`, `tree_members`, `tree_invites`, `user_api_keys` (encrypted in Vault), `research_runs`, and `research_proposals`; migrate the original family tree to Tree #1 without breaking the live site.
- **Phase 1 — Closed Beta:** Self-service sign-up, invite links (WhatsApp / email / QR), simplified 3-role model (`viewer`, `editor`, `owner`), per-tree visibility (`private` vs `public`), 10 UI languages (including RTL), and AI research powered by users' own API keys (Anthropic, OpenAI).
- **Phase 2 — Multi-Model Research & Cross-Tree Connections:** Add Google Gemini key support, server-side multi-model cross-referencing and merging, and a nightly cross-tree matching engine (comparing deceased individuals only; connecting trees only with mutual owner consent).
- **Phase 3 — Public Launch & PWA:** Installable Progressive Web App (`manifest.webmanifest`, `sw.js`, icons), transactional email notifications & SPF/DKIM/DMARC + Custom SMTP runbook, configurable `Support by email` links, and optional deceased-only public memorial pages (`#30`).
