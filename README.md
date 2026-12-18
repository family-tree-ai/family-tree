# Our Family Tree

A family-tree website for one family. The tree centres on whoever is signed in and shows everyone's relationship to them. The site is in Hebrew (right-to-left), French and English.

Built with Vite, React and TypeScript. Supabase provides sign-in with Google, a Postgres database with row-level security, and file storage. The site is hosted on GitHub Pages.

## Features

- Family tree that centres on the viewer, with a wide view that highlights the chain between any two people
- Person panel with life events, documents, photos and a family tab
- Latin and native names, with the native language chosen from a list
- Automatic translation of free text into the viewer's language (in browsers that support it)
- Upcoming birthdays, memorial days (Hebrew or Gregorian calendar) and wedding anniversaries
- Map of places, export to ZIP (SVG, a page per person, GEDCOM)
- Roles: guest, pending, member (suggests changes), admin (edits and approves)
- Research findings with a confidence score, reviewed and approved by admins

## Running locally

```bash
npm install                                # first time only
cp .env.example .env.local                 # add the Supabase URL and publishable key
npm run dev                                # then open http://localhost:5173
VITE_BACKEND=local npx vite --port 5174    # offline prototype, data kept in localStorage
npm run build                              # type check, build, and check that no private data reached dist/
```

## Importing a GEDCOM file

1. Export the tree to a GEDCOM file from your genealogy software or site.
2. Put the `.ged` file in the project folder.
3. Run `npm run import:gedcom`.

## Database

Database schema changes are managed exclusively via versioned **Supabase CLI migrations** under `supabase/migrations/` (configured in `supabase/config.toml`) — **no manual SQL Editor schema edits**.

```bash
npm run db:migration:new <name>   # create a new timestamped migration file
npm run db:lint                   # lint SQL migrations with Supabase CLI
npm run db:reset:local            # rebuild local Supabase DB + synthetic seed.sql
```

- `supabase/seed.sql` contains **100% synthetic, fictional family data** for local and `develop` testing only (never run against production).
- Follow backward-compatible **expand-and-contract** migrations so production deploys stay zero-downtime.
- Setting up Google sign-in and isolated `develop`/`production` Supabase projects is described in [SETUP.md](SETUP.md).

## Deployment

`develop` is the default integration branch; `production` is the live deployment branch (`.github/workflows/deploy.yml`). Environment variables and secrets are scoped per GitHub Environment (`develop` and `production`).

## Project structure

| Path | Contents |
|---|---|
| `src/App.tsx` | App state, URL routing, panels and admin pages |
| `src/types.ts` | Data types: `Person`, `Union`, `FamilyData`, `Finding` |
| `src/lib/graph.ts` | Who is related to whom: parents, children, partners, siblings, chains |
| `src/lib/relation.ts` | The relationship between the viewer and each person |
| `src/lib/layout.ts`, `joinLayout.ts`, `fullLayout.ts` | Tree layouts |
| `src/lib/i18n.ts` | All texts in the three languages, kinship terms, names, Hebrew dates |
| `src/lib/events.ts` | Upcoming birthdays, memorial days and anniversaries |
| `src/lib/translate.tsx` | In-browser translation of free text |
| `src/components/` | Screens: tree, person panel, forms, documents, map, admin |
| `src/data/` | Data access: Supabase (`cloudStore.ts`) and the local prototype (`store.ts`) |
| `supabase/migrations/` | Versioned Supabase CLI SQL migrations (source of truth for tables, RLS, RPCs, Storage) |
| `supabase/seed.sql` | Idempotent 100% synthetic fictional seed data for local/dev only |
| `supabase/config.toml` | Supabase CLI local and migration configuration |
| `scripts/` | GEDCOM import, build checks, geocoding, upload preparation |

## Documentation

- [CLAUDE.md](CLAUDE.md): instructions for Claude Code (Hebrew), loaded automatically in every session
- [PARTNER-HANDOFF.md](PARTNER-HANDOFF.md): product, code structure, concepts and the plan for a version open to every family (Hebrew)
- [docs/mockups/](docs/mockups/): design mockups (open the HTML files in a browser); [My Family Tree - mockup.pdf](My%20Family%20Tree%20-%20mockup.pdf) has the screens of the general version

## Privacy

Our family's files never go into this repository: the family data lives in Supabase. `.gitignore` and `npm run prepare-upload` keep out GEDCOM files (`*.ged`), local data files (`src/data/*.local.json`), saved sources, private notes and `.env.local`. `prepare-upload` also scans every file it copies for family names and stops if it finds one, and the build fails if a family name appears in `dist/`.
