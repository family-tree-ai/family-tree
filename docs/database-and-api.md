# Database & API Layer

This document describes the Supabase PostgreSQL schema, Row Level Security (RLS) policies, RPC functions, Storage configuration, and the frontend data access layer (`cloudStore.ts` and `store.ts`).

## Database Source of Truth (Supabase CLI Migrations)

All database schema changes, RLS policies, RPCs, triggers, and Storage bucket policies are versioned exclusively under **`supabase/migrations/`** (configured by [`supabase/config.toml`](../supabase/config.toml)):

- **Zero Manual SQL Editor Changes:** Never modify production tables, policies, or functions manually in the Supabase SQL Editor. Author every change as a new migration via `npm run db:migration:new <name>` and apply via `supabase db push` (or CI/CD).
- **Baseline Migration:** [`supabase/migrations/20261218194743_initial_schema.sql`](../supabase/migrations/20261218194743_initial_schema.sql) captures the complete baseline schema migrated from legacy `supabase/schema.sql`.
- **Expand-and-Contract Rule:** Write migrations to be backward-compatible with the currently deployed frontend (add new nullable columns/tables first, deploy app code, then remove deprecated columns in a follow-up migration).
- **Synthetic Seeding (`supabase/seed.sql`):** [`supabase/seed.sql`](../supabase/seed.sql) provides idempotent, **100% synthetic fictional family data** (multi-generation living & deceased people, unions, sample research findings, sample document entries, and conditional sample suggestion) for local (`npm run db:reset:local`) and `develop` environments only — **never run against production**.
- **Required Extensions:** `unaccent` (in the `extensions` schema) for accent-insensitive name normalization during sign-up matching.

## Tables (`public` Schema)

| Table | Primary Key | Key Columns | Purpose |
|---|---|---|---|
| `people` | `id text` | `data jsonb`, `updated_at`, `updated_by` | One row per person; `data` stores the `Person` JSON object (`src/types.ts`) |
| `unions` | `id text` | `data jsonb`, `updated_at`, `updated_by` | One row per couple/parent unit; `data` stores the `Union` JSON object |
| `profiles` | `user_id uuid` (FK `auth.users`) | `email`, `display_name`, `avatar_url`, `role` (`pending`/`viewer`/`member`/`admin`), `person_id` (unique FK `people`), `claim jsonb`, `attempts`, `registered_at`, `created_at` | One row per Google account, auto-created on first sign-in |
| `pending_users` | `email text` (lowercased) | `role` (`viewer`/`member`/`admin`), `person_id` (unique FK `people`), `invited_by`, `created_at` | Admin-invited emails waiting for their first Google sign-in; auto-deleted on first login |
| `suggestions` | `id uuid` | `created_by`, `created_at`, `summary`, `change jsonb`, `status` (`pending`/`approved`/`rejected`), `decided_by`, `decided_at` | Diff-based edit requests submitted by `member` users |
| `findings` | `id text` | `data jsonb`, `added_by`, `added_at` | Genealogical research proposals (`Finding` JSON) |
| `finding_decisions` | `finding_id text` | `record jsonb`, `decided_by`, `decided_at` | Admin approval/rejection history and undo snapshots (`DecisionRecord`) |

## Roles & Row Level Security (RLS)

All seven tables have RLS enabled. Direct table privileges are revoked from `anon` and granted to `authenticated`, with access strictly gated by RLS policies and helper functions (`can_read_tree()`, `is_member()`, `is_admin()`):

| Role | Where Defined | `people` / `unions` | `profiles` | `pending_users` | `suggestions` | `findings` / `finding_decisions` |
|---|---|---|---|---|---|---|
| `guest` | Client-side only (unauthenticated `anon`) | No direct table access; reads via `guest_tree()` RPC only (full details for deceased, names/links only for living, `fromSource` docs excluded) | None | None | None | None |
| `pending` | `profiles.role = 'pending'` | No direct table access; reads via `guest_tree()` / `tree_names()` RPC | Select own row | None | None | None |
| `viewer` | `profiles.role = 'viewer'` | `SELECT` all rows (read-only, not linked to a person) | Select own row | None | None | None |
| `member` | `profiles.role = 'member'` | `SELECT` all rows | Select own row | None | `INSERT` own (`created_by = auth.uid()`), `SELECT` own | None |
| `admin` | `profiles.role = 'admin'` | Full `SELECT/INSERT/UPDATE/DELETE` | `SELECT` & `UPDATE` all rows | `SELECT`, `INSERT`, `DELETE` all rows | `SELECT`, `UPDATE`, `DELETE` all rows | Full `SELECT/INSERT/UPDATE/DELETE` |

## Database Triggers

1. **`on_auth_user_created` (`handle_new_user()`):** Fires `AFTER INSERT` on `auth.users`. Checks `public.pending_users` for a case-insensitive match on `new.email`; if found, atomically deletes the pending row and inserts `public.profiles` with the invited `role`, optional `person_id` (if still unlinked, backfilling their Google avatar via `fill_photo()`), and `registered_at = now()`. Otherwise inserts a `public.profiles` row with `role = 'pending'`, pulling `email`, `full_name`/`name`, and `avatar_url`/`picture` from Google OAuth metadata.
2. **`keep_one_admin` (`keep_one_admin()`):** Fires `BEFORE UPDATE` on `public.profiles`. Raises an exception (`At least one admin is required`) if an update attempts to demote the last remaining `admin`.

## SQL RPC Functions (`SECURITY DEFINER`)

| Function | Executable By | Behavior |
|---|---|---|
| `guest_tree()` | `anon`, `authenticated` | Returns `{ home, people, unions }` JSONB. Sets `home` to the first admin's `person_id`. Deceased people include full details except documents flagged `fromSource: true`; living people include only names, `nativeLang`, `sex`, and `deceased: false`. |
| `tree_names()` | `authenticated` | Returns `{ people, unions }` JSONB containing only names, `nativeLang`, `sex`, and family links for signed-in `pending` accounts. |
| `register_profile(first_he, last_he, first_en, last_en, father, mother)` | `authenticated` | Attempts to match a new user to a unique, unlinked person card using accent/punctuation-normalized word matching (`norm_name`, `name_match`) on first name, surname/married name, and **all** recorded parents. Capped at **3 attempts** to prevent tree probing. On unique match, links `person_id`, promotes `pending` to `member`, and backfills their Google avatar via `fill_photo()`. |
| `admin_link(target, pid)` | `authenticated` (admin check inside) | Links or unlinks (`pid = null`) a user account to a person card. Linking a `pending` user automatically promotes them to `member` and backfills their Google avatar if the card has no photo. |
| `norm_name(t)` / `name_match(input, ...)` | Internal helpers | Normalizes Latin/Hebrew text (lowercase, `unaccent`, strips quotes/geresh) and checks exact or word-boundary matches. |
| `fill_photo(pid, url)` | Internal only (revoked from `public`, `anon`, `authenticated`) | Copies a user's Google profile picture onto their `people.data.photo` field only if currently empty. |

## Supabase Storage (`photos` Bucket)

- **Bucket:** `photos` (`public = true`), storing uploaded portraits, documents, and research source copies under randomized filenames so URLs are unguessable and only exposed to authorized viewers.
- **Storage RLS Policies (`storage.objects`):**
  - `members upload photos`: `INSERT` allowed for `authenticated` where `is_member()`.
  - `admins delete photos` / `admins list photos`: `DELETE` and `SELECT` allowed for `authenticated` where `is_admin()`.

## Frontend Data Access Layer

- **Cloud Store (`src/data/cloudStore.ts`):** Wraps `@supabase/supabase-js` calls for loading full/guest/names-only trees, upserting/deleting `people` and `unions`, uploading/deleting Storage files, managing `suggestions`, `findings`, `finding_decisions`, `profiles`, and `pending_users` (`listPendingUsers`, `inviteUser`, `deletePendingUser`), and invoking `register_profile` and `admin_link`.
- **Local Store (`src/data/store.ts` & `src/data/localSeed.ts`):** Browser-only `localStorage` persistence used when `VITE_BACKEND=local` or when Supabase env vars are unset. Reads optional gitignored `src/data/*.local.json` files during local development (stripped to `null` in production builds by `vite.config.ts`).

## Planned Database Evolution

- **Automated Migrations (Issue `#1`):** Supabase CLI migrations (`supabase/migrations/`), `supabase/config.toml`, and synthetic `supabase/seed.sql` are established for local dev and isolated `develop`/`production` Supabase projects (Issue `#4`).
- **Multi-Tree Schema (Phase 0, `PARTNER-HANDOFF.md` Section 8):** Add `trees`, `tree_members` (`viewer` / `editor` / `owner`), `tree_invites`, `user_api_keys` (encrypted in Vault), `research_runs`, and `research_proposals`; scope all existing tables and Storage paths by `tree_id`.
