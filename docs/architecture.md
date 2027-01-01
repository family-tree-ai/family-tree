# Architecture

This document describes the high-level architecture, technology stack, backend modes, privacy boundaries, and directory structure of **My Family Tree**.

## High-Level Overview

My Family Tree is a single-page web application (SPA) built with **React 18**, **TypeScript**, and **Vite**, backed by **Supabase** (Google OAuth, PostgreSQL with Row Level Security, and Storage).

```mermaid
flowchart LR
    Browser["Browser SPA (React + TypeScript + Vite)"]
    Auth["Supabase Auth (Google OAuth / PKCE)"]
    DB["Supabase Postgres (Tables, RLS, RPC Functions)"]
    Storage["Supabase Storage ('photos' bucket)"]
    Local["Local Prototype Mode (localStorage + optional *.local.json)"]

    Browser -->|"Cloud Mode (default)"| Auth
    Browser -->|"Cloud Mode"| DB
    Browser -->|"Cloud Mode"| Storage
    Browser -.->|"VITE_BACKEND=local"| Local
```

### Key Architectural Principles

1. **Zero UI Framework Overhead:** No external component library (such as MUI or Tailwind) is used. All styling is authored in custom CSS (`src/styles.css` and `src/material.css`) following a Material 3 layout structure with a warm classic palette.
2. **Database-Enforced Security:** Access control is enforced in PostgreSQL via Row Level Security (RLS) and `SECURITY DEFINER` RPC functions (`guest_tree`, `tree_names`, `register_profile`, `admin_link`), never relying solely on frontend visibility checks.
3. **Public Repo / Private Data Separation:** The repository is public and contains **zero** real family data. Real data lives in Supabase (cloud) or in gitignored `*.local.*` files on the owner's machine. Both Vite build plugins and post-build scripts enforce this boundary.
4. **URL-Driven Deep-Linking:** View state (selected person, focus person, active view/tab, tree filters, wide-view mode, map filters) is synchronized with `location.hash` via `src/lib/urlState.ts`, enabling shareable links and browser Back/Forward navigation without conflicting with OAuth `?code=` query parameters.

## Technology Stack

| Layer | Technology | Notes |
|---|---|---|
| Build & Dev Server | Vite 6 (`vite`, `@vitejs/plugin-react`) | Relative base (`./`) for static hosting compatibility; custom `keepPrivateDataOut` build plugin |
| UI Runtime | React 18, TypeScript 5.8 | Strict TypeScript checked via `tsc -b` |
| Tree Visualization | `d3-hierarchy`, `d3-selection`, `d3-zoom` | Custom SVG canvas with pan/zoom, hourglass layout, joined wide-view layout, and full-tree export layout |
| Interactive Map | Leaflet 1.9 (`leaflet`) | Event pins (birth, death, burial, marriage) and curved journey arcs between places |
| Backend & Auth | `@supabase/supabase-js` | Google OAuth with PKCE flow, Postgres JSONB tables + RLS, Storage |
| In-Browser Translation | Chrome Translator API (`src/lib/translate.tsx`) | Optional client-side translation of free text; never persisted |
| Packaging / Export | Custom ZIP generator (`src/lib/zip.ts`), GEDCOM & SVG exporters (`src/lib/exporter.ts`) | Client-side export without external server |

## Dual Backend Modes

The entry point (`src/main.tsx`) selects the runtime mode based on `CLOUD` in `src/lib/supabase.ts`:

- **Cloud Mode (`CLOUD === true`):** Active when `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` are configured and `VITE_BACKEND !== 'local'`.
  - Wraps `<App />` inside `<AuthGate />`, which manages Google OAuth sign-in, the interactive sample tree, and first-time registration (`OnboardingWizard` / `register_profile`).
  - Reads and writes data through `src/data/cloudStore.ts`.
- **Local Prototype Mode (`CLOUD === false`):** Active when `VITE_BACKEND=local` or when Supabase environment variables are absent.
  - Bypasses `<AuthGate />` and renders `<App />` directly.
  - Reads and writes data through `src/data/store.ts` (`LocalStore`, backed by `localStorage` and optional gitignored `src/data/*.local.json` seed files).
  - Includes a dev-only admin toggle for testing member vs. admin flows locally.

## Privacy & Data Isolation Architecture

Because the repository is public, multiple defense-in-depth layers protect personal family data:

1. **Git Exclusions (`.gitignore`):** Blocks `*.ged`, `src/data/*.local.json`, `src/data/sources.local/`, `*.local.md`, `notes.local/`, `upload.local/`, `design-backup.local/`, and `.env.local`.
2. **Build-Time Stripping (`vite.config.ts`):** The custom `keepPrivateDataOut()` Vite plugin intercepts any import matching `/\.local\.json$/` during `vite build` and replaces it with `export default null;`.
3. **Post-Build Verification (`scripts/check-dist.mjs`):** Runs automatically as part of `npm run build`. Extracts distinctive strings from any local `*.local.json` files present on the machine and fails the build if any private string or `.pdf` file appears in `dist/`.
4. **Upload Guard (`scripts/prepare-upload.mjs`):** Copies only non-private project files into `upload.local/` and scans text files for family names and prohibited commercial genealogy site names before allowing upload.
5. **Public & Pending Data Filtering (`supabase/migrations/` & `src/worker/publicTree.ts`):**
   - `guest_tree()` (used for `pending` accounts, database-level public-tree privacy enforcement, and Cloudflare Worker bot endpoints in `#6`; unauthenticated "Continue as guest" entry from the sign-in screen is disabled per `#97`) returns full details only for deceased individuals (excluding `fromSource` research documents that may mention living relatives) and strips living individuals down to names, sex, and relationship links.
   - `src/worker/publicTree.ts` adds a second defense-in-depth layer at the Cloudflare edge so bot/crawler routes (`/sitemap.xml`, `/llms.txt`, `/llms-full.txt`, `/person/:id`, `/person/:id.md`, and bot `/`) render strictly deceased individuals, non-`fromSource` documents, and deceased-only family links — never exposing living individuals by name, ID, or details.
   - `tree_names()` returns names and relationship links only for pending accounts.

## Repository Structure

```text
family-tree/
├── .agents/skills/             # Project-local Antigravity agent skills
├── .github/workflows/
│   ├── ci.yml                  # PR & branch CI (lint, test, build, privacy scan, Wrangler dry-run, Supabase lint + RLS)
│   ├── deploy-develop.yml      # Publishes develop to gh-pages /dev/ (noindex) + staged Cloudflare Worker (family-tree-dev)
│   ├── deploy-production.yml   # Gated production DB push + gh-pages / + staged Cloudflare Worker (family-tree-prod)
│   ├── release.yml             # Automated SemVer tagging & GitHub Releases
│   ├── sync-prod-to-dev.yml    # Manual gated prod -> dev data refresh
│   └── nightly-connection-finder.yml # Nightly cross-tree connection matching job
├── docs/                       # Application documentation & HTML design mockups
│   ├── README.md               # Documentation index
│   ├── ISSUE-TRACKING.md       # GitHub Issue tracking guidelines
│   └── mockups/                # Static HTML design mockups
├── public/                     # Static public assets (logos, icons/, manifest.webmanifest, sw.js, privacy.html, terms.html)
├── scripts/                    # CLI & build utility scripts
│   ├── check-dist.mjs          # Post-build privacy leak scanner
│   ├── gedcom.mjs              # GEDCOM parser/formatter helpers
│   ├── geocode.ts              # Geocoding utility for place coordinates
│   ├── import-gedcom.mjs       # Imports .ged file into local JSON
│   ├── mockup-to-pdf.mjs       # Exports HTML mockup to PDF
│   ├── prepare-upload.mjs      # Prepares safe upload.local/ batches for browser upload
│   └── session-to-markdown.mjs # Converts session transcripts to Markdown
├── src/
│   ├── main.tsx                # Entry point (Cloud AuthGate vs Local mode)
│   ├── worker.ts               # Cloudflare Worker entry point (Static Assets, edge caching, bot/AI-bot routes, /healthz, /api/*)
│   ├── worker/                 # Worker helpers (publicTree.ts guest_tree() privacy sanitizer, renderers.ts HTML/XML/Markdown)
│   ├── App.tsx                 # Top-level app state, URL sync, view routing, modals
│   ├── types.ts                # Core TypeScript domain models
│   ├── styles.css              # Base application styles
│   ├── material.css            # Material 3 layout & warm classic color overrides
│   ├── components/             # React UI components (Tree, Map, PersonSheet, Admin, Auth)
│   ├── data/                   # Data stores (cloudStore.ts, store.ts, localSeed.ts, placeCache.ts)
│   └── lib/                    # Pure domain logic (graph, relation, layouts, i18n, events, score, ops, diff, exporter)
├── supabase/
│   ├── config.toml             # Supabase CLI project configuration
│   ├── migrations/             # Versioned Postgres migrations (tables, RLS, RPCs, Storage)
│   ├── functions/              # Supabase Edge Functions (research-worker, turnstile-verify, connection-finder, analyze-upload)
│   └── seed.sql                # Synthetic fictional seed data for local/dev testing only
├── index.html                  # Vite HTML shell
├── vite.config.ts              # Vite build config + keepPrivateDataOut plugin
├── wrangler.jsonc              # Cloudflare Workers with Static Assets config (develop & production envs)
├── worker-configuration.d.ts   # Wrangler-generated Cloudflare Worker binding & runtime types
├── tsconfig.worker.json        # Isolated TypeScript config for src/worker.ts
├── package.json                # Dependencies and npm scripts
├── AGENTS.md                   # AI agent instructions (loaded automatically)
├── CLAUDE.md                   # Claude Code instructions & iron rules
├── PARTNER-HANDOFF.md          # Product context and global roadmap
├── README.md                   # Repository overview
└── SETUP.md                    # Google OAuth & Supabase setup instructions
```

## Planned Target Architecture

As tracked under GitHub Issue `#9` (Cloud Deployment & CI/CD Epic), `#37` (Background Worker Runtime), and `PARTNER-HANDOFF.md` Section 8, the architecture evolves in three major directions:

1. **Cloudflare Workers + Isolated Environments:** Move static hosting from GitHub Pages to **Cloudflare Workers with Static Assets** with dedicated `develop` and `production` environments, automated Supabase CLI migrations, and a Worker layer that exposes public tree content (deceased individuals) to search engines and AI bots.
2. **Multi-Tree Global Platform ("My Family Tree"):** Partition all data by `tree_id` with three roles (`viewer`, `editor`, `owner`), per-tree visibility (`private` / `public`), invite links, user-supplied AI research keys (Anthropic, OpenAI, Google Gemini), and a nightly cross-tree connection matching engine.
3. **Durable Background Worker Runtime (ADR 0001):** Multi-minute AI research runs execute via a Postgres-backed durable job queue (`research_runs` with `FOR UPDATE SKIP LOCKED`) and resumable chunked Supabase Edge Function worker (`supabase/functions/research-worker/index.ts`), with exponential backoff retries, per-step & overall timeouts, heartbeats, stuck-job recovery (`sweep_stuck_research_runs`), idempotent proposal writes, token/spend accounting, and operator alerting (`worker_alerts`). See [`docs/adr/0001-background-worker-runtime.md`](adr/0001-background-worker-runtime.md).
