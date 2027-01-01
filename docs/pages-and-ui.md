# Pages, Views & UI Architecture

This document describes all screens, views, navigation patterns, modals, URL deep-linking, and visual design standards in **My Family Tree**.

## Entry & Authentication Screens (`AuthGate.tsx`)

When running in Cloud Mode (`CLOUD === true`), `<AuthGate />` controls access before rendering `<App />`:

1. **Sign-In Screen:**
   - Displays the app branding, a 10-language switcher, and a **Sign in with Google** button (PKCE OAuth flow; unauthenticated "Continue as guest" entry has been removed, while visitors can still explore the interactive fictional sample tree from `LandingPage.tsx`).
   - Links to `public/terms.html` and `public/privacy.html`.
2. **First-Time Registration ("Who are you?"):**
   - Shown after a user's first Google sign-in if they are not yet linked to a person card (`person_id === null`).
   - Collects Hebrew/native and English/Latin first & last names plus father's and mother's first names.
   - Calls `register_profile(...)` to attempt automatic matching (up to 3 attempts).
   - If matched uniquely, upgrades the user to `member` and centers the tree on their card; otherwise enters the app in `pending` mode (names and relationships only) awaiting admin approval.

## Main Application Views (`App.tsx`)

The main application switches between five top-level views (`view: 'tree' | 'map' | 'connect' | 'upload' | 'admin'`):

| View | Hash Param | Who Can Access | Primary Component(s) |
|---|---|---|---|
| **Tree** (default) | *(none)* | All roles (`guest`, `pending`, `viewer`, `member`, `admin`) | `TreeView.tsx`, `PersonPanel.tsx`, `EventsBell.tsx`, `SearchBox.tsx` |
| **Places Map** | `#view=map` | `guest`, `viewer`, `member`, `admin` (hidden for `pending` names-only accounts) | `MapView.tsx` |
| **Connect** | `#view=connect` | Signed-in tree members (`viewer`/`member`/`admin`) and local/sample demo | `ConnectionsView.tsx` |
| **Upload & AI** | `#view=upload` | Signed-in tree members (`viewer`/`member`/`admin`) and local/sample demo | `AiFileUploadView.tsx` |
| **Admin** | `#view=admin` | `admin` only | `AdminPage.tsx` and its tab components |

### Tree View (`TreeView.tsx`)
- **Top Bar & Navigation (`MobileChrome.tsx`):**
  - Top bar integrated into the soft botanical backdrop (`#EEF2E8` light / `#0D110C` dark) with pill-shaped search input (`SearchBox.tsx`), slim left navigation rail on desktop (`> 720px`) with tonal active pills, and bottom navigation bar on mobile (`<= 720px`).
  - View switcher (Tree, Map, Connect, Upload & AI, Admin for admins).
  - **Upcoming Events Bell** (`EventsBell.tsx`) with honey-gold badge count and dropdown list.
  - **Account Menu** (`AccountMenu`): Language selector, **Theme selector (`Auto` / `Light` / `Dark`, persisted via `src/lib/theme.ts`)**, auto-translate toggle (when supported by browser), Export ZIP trigger (for `member`/`admin`), sign-in/register/sign-out actions, and a footer with the Privacy link and build-time app version (`v<package.json version>`).
- **Filter Chips (`FilterChips`):**
  - Pill-shaped filter chips inside the top of the floating main workspace pane: lineage side (`all`, `father`, `mother`), ancestor/descendant depth (`up`/`down`), **Back to me**, **Wide view** (`keepView`) toggle, and **Dim others** (`dimOthers`) toggle.
- **Today Strip (`TodayStrip`):** Compact honey-gold banner displayed inside the floating workspace pane above the tree canvas whenever a family birthday, memorial day, or anniversary falls on today's date.
- **Interactive SVG Canvas:** Renders person cards with botanical male/female accent stripes and soft tinted avatars, union connectors, generation tiers, botanical green focus/selection rings, and honey-gold relationship chain highlights over an airy warm linen (`#FAF8F3`) or forest-night (`#131812`) canvas.

### Person Panel / Sheet (`PersonPanel.tsx`, `PersonSheet.tsx`)
Selecting any person in the tree opens their detail view:
- **Desktop (`> 720px`):** Docked **side panel** beside the tree canvas.
- **Mobile (`<= 720px`):** Swipeable **bottom sheet** over the tree (`useIsMobile` hook in `src/lib/useMobile.ts`).

The panel contains up to four tabs (persisted in URL hash via `pt`):
1. **`details`:** Avatar/photo, full Latin & native names, relationship to the viewer, gold relationship chain path (in wide view), life events (birth, death, burial with Hebrew calendar dates), biography (with in-browser translation bar), and custom facts.
2. **`family`:** Parents, spouses/partners (with marriage/divorce details and union edit button), siblings, and children — each clickable to navigate directly to that person.
3. **`docs`:** Thumbnails of attached photos and documents, plus buttons to open the full gallery, add new files, or launch **Analyze files with AI** pre-biased to that person's branch.
4. **`review`** *(admins only, when pending findings exist)*: Inline `PersonReview.tsx` showing research findings specific to the selected person.

Action buttons allow editing the person, adding a relative (`parent`, `partner`, `child`, `sibling`), or deleting the person (admins edit directly; members submit suggestions).

### Places Map View (`MapView.tsx`)
- Full-bleed Leaflet map showing geocoded family locations.
- Filter toggles for event kinds (`birth`, `death`, `burial`, `marriage`) and migration/journey arcs (`mr`).
- Interactive marker popups listing people and dates at each location, with one-click navigation back to the person in the tree.

### Admin View (`AdminPage.tsx`)
Accessible only to `admin` users, organized into five tabs (`#view=admin&tab=<tab>`):

| Tab Key | Component | Purpose |
|---|---|---|
| `suggestions` | `SuggestionsList.tsx` | Review, inspect diffs, approve, or reject member-submitted edit suggestions |
| `research` | `ReviewPage.tsx` | Filterable list of research findings with confidence scores, evidence breakdown, source quotes, and approve/reject/undo controls |
| `researchTree` | `ResearchTree.tsx` | Full-width visual tree overlay showing proposed research findings and new relatives in context |
| `users` | `UsersAdmin.tsx` | Invite users by email (`viewer`, `member`, or `admin`) into a Pending Users table (auto-removed on first login), manage registered Google accounts, inspect registration claims, link accounts to tree cards, approve pending users, and manage roles |
| `import` | `AdminTools` / `ImportPanel` (`AdminPage.tsx`) | Upload new local findings, update cloud findings, attach source copies, clean up rejected Storage files, download JSON backup, and one-time cloud migration |

## Modals & Dialogs

- **Person Form (`PersonForm.tsx`):** Create or edit a person (Latin & native names, native language picker, sex, birth/death/burial dates & places, photo upload, biography, custom facts).
- **Union Form (`UnionForm.tsx`):** Edit a couple's relationship kind (`married` / `partners`), marriage event, divorce status, and divorce event, or delete the union.
- **Documents Gallery (`Documents.tsx`):** Lightbox viewer for images/PDFs/files with download, source link, metadata, upload, and delete actions.
- **Export Dialog (`ExportDialog.tsx`):** Configures and triggers client-side ZIP export (SVG chart, per-person pages, GEDCOM).
- **Action Sheet (`ActionSheet` in `PersonSheet.tsx`):** Mobile bottom sheet / desktop dialog for choosing a relative type to add.

## URL Hash State & Deep-Linking (`src/lib/urlState.ts`)

Screen state is mirrored to `location.hash` using `replaceState`/`pushState` and synchronized with `popstate` (Back/Forward). Priority order: **URL hash > saved browser preference (`prefs.ts`) > default**.

| Hash Key | Meaning |
|---|---|
| `view` | Active top-level view (`map`, `connect`, `upload`, `admin`; omitted for `tree`) |
| `tab` | Active admin tab (`suggestions`, `research`, `researchTree`, `users`, `import`) |
| `p` | Currently selected person ID |
| `pt` | Active tab inside `PersonSheet` (`details`, `family`, `docs`, `review`) |
| `f` | Focus person ID (when different from `p` or viewer) |
| `side` | Lineage side filter (`father`, `mother`; omitted for `all`) |
| `up` / `down` | Ancestor / descendant generation depth (integer or `all`) |
| `keep` / `dim` | Wide view (`1`) and dim non-chain cards (`1`) |
| `mk` / `mr` | Map event kind filters and journey arcs toggle (`MAP_KEYS`) |
| `REVIEW_KEYS` / `RTREE_KEYS` | Filter state for the Research list and Research Tree tabs |
| `#memorial/<treeId>/<personId>` | Standalone public biographical memorial page (`MemorialPage.tsx`) for a published deceased ancestor (accessible without sign-in; living relatives never shown) |

## Design System & Responsive Rules (Botanical Workspace — Proposal E, Issue `#79`)

Defined in `src/styles.css`, `src/material.css`, and `src/lib/theme.ts`, with the approved interactive mockup stored at [`docs/mockups/design-facelift-mockups.html`](mockups/design-facelift-mockups.html):

- **Architecture:** Material 3 Workspace layout (soft backdrop framing floating `20px`-rounded workspace panes, slim desktop nav rail with tonal active pills, borderless pill search bar, `14px`-rounded person cards, docked right inspector on desktop, swipeable bottom sheet on mobile `<= 720px`) paired with the **Modern Botanical** color palette.
- **Typography:**
  - **Display & Headings (`--font-display`):** `Plus Jakarta Sans`, `Roboto`, `Noto Sans Hebrew`, system sans-serif.
  - **Body & UI (`--font`):** `Roboto`, `Plus Jakarta Sans`, `Noto Sans Hebrew`, system sans-serif.
- **Light & Dark Color Tokens (WCAG AA+ contrast):**

| Token | Light Mode | Dark Mode | Purpose |
|---|---|---|---|
| `--bg-backdrop` | `#eef2e8` | `#0d110c` | Outer workspace backdrop, top bar, desktop nav rail |
| `--bg` | `#faf8f3` | `#131812` | Main floating workspace pane & airy tree canvas |
| `--surface` | `#ffffff` | `#1b2119` | Person cards, docked side panel, mobile sheet, modals |
| `--surface-2` | `#e4ebdd` | `#232b21` | Tonal pill search bar, subtle surface fill & hover states |
| `--card-line` / `--line` | `#d9e0d1` | `#323c2f` | Crisp 1px borders and hairlines |
| `--ink` / `--ink-2` | `#182016` / `#4f594c` | `#e8eee4` / `#aeb8a8` | Primary and secondary readable text |
| `--accent` / `--accent-soft` | `#2d5a27` / `#dcebd3` | `#9ad489` / `#243b21` | Primary botanical forest/mint accent & active tonal pills |
| `--gold` / `--gold-soft` | `#b88412` / `#fdf2d4` | `#efc567` / `#3a3016` | Relationship chain highlight, Today banner, notification badges |
| `--male` / `--male-soft` | `#3b76b0` / `#dfecf9` | `#85bae8` / `#1a2d3f` | Male card start accent stripe & soft tinted avatar |
| `--female` / `--female-soft` | `#c45c82` / `#fce6ee` | `#e899b5` / `#3d1e2a` | Female card start accent stripe & soft tinted avatar |

- **Theme Switching (`src/lib/theme.ts`):**
  - Supports `Auto` (`prefers-color-scheme` system detection), `Light` (`data-theme="light"`), and `Dark` (`data-theme="dark"`) via the Account Menu, persisted in `localStorage` (`family-tree:theme`) and synchronized with `<meta name="theme-color">`.
- **UI Guardrails:**
  - **Zero floating action buttons (FABs)** and **zero duplicate action buttons** (single Edit/Center actions in `PersonSheet`).
  - Every new screen or visual change starts as an HTML mockup in `docs/mockups/` and must be verified on both **desktop (`> 720px`)** and **mobile (`<= 720px` breakpoint)** in Light and Dark modes.
  - Full **RTL** (Hebrew, Arabic) and **LTR** (English, French, etc.) layout mirroring via `document.documentElement.dir` and CSS logical properties.
- **Legal & GDPR Self-Service Surfaces (Issue `#31`):**
  - Static bilingual pages [`public/privacy.html`](../public/privacy.html) (GDPR Privacy Policy) and [`public/terms.html`](../public/terms.html) (Terms of Service) linked from the Sign-In screen (`AuthGate.tsx`, with 16+ minimum age notice) and **Settings → Privacy & data** (`SettingsModal.tsx`).
  - **Settings → Privacy & data** provides self-service full tree export (GEDCOM / ZIP), an owner-only Privacy & living-data access log viewer, owner-only permanent tree deletion, and permanent account deletion (each guarded by typed `DELETE` confirmation).
- **Sign-In & 3-Step Onboarding (`AuthGate.tsx`, `OnboardingWizard.tsx`, Issues `#23`, `#80`, `#97`):**
  - Sign-In screen currently offers **Google OAuth** only (Apple OAuth, Email magic link, and **Continue as guest** are removed), shows a personalized inviter banner for `#join/<code>` links, and displays **Who sees what** privacy explainer cards.
  - Lazy-loaded `OnboardingWizard` provides a 3-step guided flow ("You → Your parents → Grandparents") with live SVG mini-tree preview, a **GEDCOM import** tab with encoding detection (UTF-8, Windows-1255, ANSEL) and preview-before-import summary, and direct launch into AI research; also accessible from the Account menu ("Create new tree / Import GEDCOM").
- **Public Landing Page & 10-Language RTL Support (`LandingPage.tsx`, Issue `#29`):**
  - Unauthenticated visitors (without a `#join/<code>` link) land on `LandingPage.tsx`, can switch live across all 10 languages (`en`, `he`, `fr`, `es`, `pt`, `de`, `ru`, `ar`, `ja`, `zh` — with RTL mirroring for `he` and `ar`), and can click **See a sample tree** to explore an interactive fictional 3-generation tree without signing in.
- **PWA Install & Public Memorial Pages (`MemorialPage.tsx`, `PersonSheet.tsx`, `SettingsModal.tsx`, Issue `#30`):**
  - Unauthenticated and authenticated visitors opening `#memorial/<treeId>/<personId>` view a warm-classic, print-friendly biographical memorial page (`MemorialPage.tsx`) featuring portrait, Latin & native names, birth/death/burial dates (with Hebrew calendar dates), optional family tribute, non-`fromSource` documents, and strictly deceased relatives (with clickable links when those relatives also have published memorials).
  - For deceased individuals in `PersonSheet.tsx` (`details` tab), editors/owners see a **Public memorial page** card to write an optional tribute, publish/unpublish, preview, or copy the shareable link (never shown for living individuals).
  - `LandingPage.tsx` and `SettingsModal.tsx` expose unobtrusive PWA install controls (`usePwaInstall`, including iOS Safari guidance) and `Support by email` (`VITE_SUPPORT_EMAIL`).
- **AI Calls Log & Live Status Inspector (`SettingsModal.tsx`, `AiCallsLogPanel.tsx`, `ActiveAiCallsPill.tsx`, Issue `#103`):**
  - **Settings → AI Calls** expands `SettingsModal` cleanly to a Desktop split-pane (`> 720px`) with a live **Call in Progress** banner (pulsing status dot, elapsed `MM:SS` timer, stage text, and Stop run action), 30-day usage/spend KPI strip, status/provider/feature/search filters, clickable call list, and a docked **Call Inspector** showing lifecycle timeline, provider/model/key metadata, prompt-free **"What Data Was Shared"** transparency chips, and an explicit prompt-protection lock notice. On Mobile (`<= 720px`), selecting a call switches to an inline inspector view with a Back header.
  - While 1+ BYOK AI calls are active (`queued`, `in_progress`, or `retrying`), an inline **`AI calls active`** pill appears in the top bar next to Events Bell & Account Menu (zero FABs) with a click popover previewing active calls and linking directly to **Settings → AI Calls**.
