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

`supabase/schema.sql` is the source of truth for tables, row-level security policies and functions. It can be run again safely. Run it in the Supabase SQL Editor after every change. Setting up Google sign-in and Supabase is described in [SETUP.md](SETUP.md).

## Deployment

Every push to `main` builds the site and publishes it on GitHub Pages (`.github/workflows/deploy.yml`). The workflow needs two repository variables: `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY`. Both are public values.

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
| `supabase/schema.sql` | Database schema and security policies |
| `scripts/` | GEDCOM import, build checks, geocoding, upload preparation |

## Documentation

- [CLAUDE.md](CLAUDE.md): instructions for Claude Code (Hebrew), loaded automatically in every session
- [PARTNER-HANDOFF.md](PARTNER-HANDOFF.md): product, code structure, concepts and the plan for a version open to every family (Hebrew)
- [docs/mockups/](docs/mockups/): design mockups (open the HTML files in a browser); [My Family Tree - mockup.pdf](My%20Family%20Tree%20-%20mockup.pdf) has the screens of the general version

## Privacy

Our family's files never go into this repository: the family data lives in Supabase. `.gitignore` and `npm run prepare-upload` keep out GEDCOM files (`*.ged`), local data files (`src/data/*.local.json`), saved sources, private notes and `.env.local`. `prepare-upload` also scans every file it copies for family names and stops if it finds one, and the build fails if a family name appears in `dist/`.
