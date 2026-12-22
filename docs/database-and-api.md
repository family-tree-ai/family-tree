# Database & API Layer

This document describes the Supabase PostgreSQL schema, Row Level Security (RLS) policies, RPC functions, Storage configuration, and the frontend data access layer (`cloudStore.ts` and `store.ts`).

## Database Source of Truth (Supabase CLI Migrations)

All database schema changes, RLS policies, RPCs, triggers, and Storage bucket policies are versioned exclusively under **`supabase/migrations/`** (configured by [`supabase/config.toml`](../supabase/config.toml)):

- **Zero Manual SQL Editor Changes:** Never modify production tables, policies, or functions manually in the Supabase SQL Editor. Author every change as a new migration via `npm run db:migration:new <name>` and apply via `supabase db push` (or CI/CD).
- **Baseline Migration:** [`supabase/migrations/20261218194743_initial_schema.sql`](../supabase/migrations/20261218194743_initial_schema.sql) captures the complete baseline schema migrated from legacy `supabase/schema.sql`.
- **Multi-Tree Isolation Migration (Issue `#22`):** [`supabase/migrations/20261220124907_multi_tree_isolation.sql`](../supabase/migrations/20261220124907_multi_tree_isolation.sql) introduces multi-tree tables (`trees`, `tree_members`, `tree_invites`, `user_api_keys`, `research_runs`, `research_proposals`, `tree_connections`), adds `tree_id` (`NOT NULL DEFAULT Tree #1`) across existing domain tables, backfills Tree #1 (`00000000-0000-0000-0000-000000000001`), and scopes Postgres RLS and Storage policies by `tree_id`.
- **3-Role Permissions & Shareable Invite Links Migration (Issue `#24`):** [`supabase/migrations/20261220165000_tree_permissions_and_invites.sql`](../supabase/migrations/20261220165000_tree_permissions_and_invites.sql) sets `trees.visibility` default to `'public'` (deceased ancestors visible; living people hidden from non-members), grants `editor` direct write access to `people`/`unions`/`findings`/`suggestions` within their tree while keeping `tree_members`/`tree_invites`/tree deletion `owner`-only, and adds `list_tree_members`, `get_invite_preview`, and `accept_tree_invite` RPCs.
- **Vault-Encrypted Personal AI Research Keys Migration (Issue `#25`):** [`supabase/migrations/20261220172000_user_api_keys_vault.sql`](../supabase/migrations/20261220172000_user_api_keys_vault.sql) adds `use_by_default`, `run_count`, and `estimated_spend_usd` to `user_api_keys` and introduces `upsert_user_api_key`, `delete_user_api_key`, `set_user_api_key_default`, and `validate_user_api_key` `SECURITY DEFINER` RPCs backed by `vault.secrets` so plaintext keys are never stored in `public` or returned to browsers.
- **User Profile Settings Migration (Issue `#40`):** [`supabase/migrations/20261220180000_user_profile_settings.sql`](../supabase/migrations/20261220180000_user_profile_settings.sql) adds `preferred_lang` and `notification_prefs` to `public.profiles` and provides `update_my_profile(...)` + `should_notify_user(...)` so signed-in users can safely update their own display name, avatar, language, and email notification preferences without any risk of self-role escalation.
- **System Admin & Audit Logs Migration (Issue `#33`):** [`supabase/migrations/20261220181500_system_admin_and_audit_logs.sql`](../supabase/migrations/20261220181500_system_admin_and_audit_logs.sql) introduces the platform-level `system_admins` table, `is_system_admin()`, privacy-preserving `audit_logs` (populated by operational triggers on `trees`, `tree_invites`, and `research_runs`), and `system_admin_overview()` + `system_admin_logs(...)` RPCs restricted strictly to `system_admins`.
- **Versioned AI Prompt Templates Migration (Issue `#34`):** [`supabase/migrations/20261220183000_ai_prompt_templates.sql`](../supabase/migrations/20261220183000_ai_prompt_templates.sql) creates `ai_prompt_templates` (versioned per stage and provider override with single-active partial unique index), links `research_runs.prompt_version_id`, seeds built-in v1 default prompts, and adds `system_admin_list_prompts`, `system_admin_save_prompt`, and `system_admin_activate_prompt` RPCs with mandatory living-people privacy/placeholder validation and audit logging.
- **System Admin Moderation & Takedown Migration (Issue `#39`):** [`supabase/migrations/20261220184500_system_admin_moderation.sql`](../supabase/migrations/20261220184500_system_admin_moderation.sql) adds suspension and Storage quota override columns to `profiles` and `trees`, enforces suspensions immediately in `tree_role()` and `guest_tree()`, and provides audited `system_admin_*` RPCs for job cancel/requeue, tree/user suspension, invite revocation, quota overrides, and GDPR/takedown cascade cleanup (DB + Storage + Vault).
- **Cloud AI Research Engine & Proposals Workflow Migration (Issue `#26`):** [`supabase/migrations/20261220190000_cloud_research_workflow.sql`](../supabase/migrations/20261220190000_cloud_research_workflow.sql) adds `scope`, `progress_pct`, `activity_log`, and `estimated_spend_usd` to `research_runs`, allows any signed-in tree member to launch research runs with their own Vault API key, and adds `start_research_run`, `stop_research_run`, `submit_research_proposal_as_suggestion`, and `dismiss_research_proposal` RPCs (paired with the Edge Function worker in `supabase/functions/research-worker/index.ts`).
- **Expand-and-Contract Rule:** Write migrations to be backward-compatible with the currently deployed frontend (add new nullable columns/tables first, deploy app code, then remove deprecated columns in a follow-up migration).
- **Synthetic Seeding (`supabase/seed.sql`):** [`supabase/seed.sql`](../supabase/seed.sql) provides idempotent, **100% synthetic fictional family data** (multi-generation living & deceased people, unions, sample research findings, sample document entries, and conditional sample suggestion) for local (`npm run db:reset:local`) and `develop` environments only — **never run against production**.
- **Required Extensions:** `unaccent` (in the `extensions` schema) for accent-insensitive name normalization during sign-up matching.

## Tables (`public` Schema)

| Table | Primary Key | Key Columns | Purpose |
|---|---|---|---|
| `people` | `id text` | `tree_id uuid` (FK `trees`, default Tree #1), `data jsonb`, `updated_at`, `updated_by` | One row per person; `data` stores the `Person` JSON object (`src/types.ts`) |
| `unions` | `id text` | `tree_id uuid` (FK `trees`, default Tree #1), `data jsonb`, `updated_at`, `updated_by` | One row per couple/parent unit; `data` stores the `Union` JSON object |
| `profiles` | `user_id uuid` (FK `auth.users`) | `email`, `display_name`, `avatar_url`, `role` (`pending`/`viewer`/`member`/`admin`), `person_id` (unique FK `people`), `claim jsonb`, `attempts`, `registered_at`, `created_at` | One row per Google account, auto-created on first sign-in; synced to Tree #1 `tree_members` via trigger |
| `pending_users` | `email text` (lowercased) | `tree_id uuid` (FK `trees`, default Tree #1), `role` (`viewer`/`member`/`admin`), `person_id` (unique FK `people`), `invited_by`, `created_at` | Admin-invited emails waiting for their first Google sign-in; auto-deleted on first login |
| `suggestions` | `id uuid` | `tree_id uuid` (FK `trees`, default Tree #1), `created_by`, `created_at`, `summary`, `change jsonb`, `status` (`pending`/`approved`/`rejected`), `decided_by`, `decided_at` | Diff-based edit requests submitted by `editor`/`member` users |
| `findings` | `id text` | `tree_id uuid` (FK `trees`, default Tree #1), `data jsonb`, `added_by`, `added_at` | Genealogical research proposals (`Finding` JSON) |
| `finding_decisions` | `finding_id text` | `tree_id uuid` (FK `trees`, default Tree #1), `record jsonb`, `decided_by`, `decided_at` | Owner/admin approval/rejection history and undo snapshots (`DecisionRecord`) |
| `trees` | `id uuid` | `slug` (unique), `name`, `description`, `visibility` (`private`/`public`), `owner_id`, `home_person_id`, `created_at`, `updated_at` | Multi-tree registry; Tree #1 (`00000000-0000-0000-0000-000000000001`) is the migrated default tree |
| `tree_members` | `(tree_id, user_id)` | `role` (`viewer`/`editor`/`owner`), `person_id`, `joined_at` | Per-tree membership and role mapping |
| `tree_invites` | `id uuid` | `tree_id`, `code` (unique), `email`, `role`, `person_id`, `max_uses`, `uses_count`, `expires_at`, `revoked_at`, `created_by` | Shareable invite links and email invites scoped to a tree |
| `user_api_keys` | `id uuid` | `user_id`, `provider` (`anthropic`/`openai`/`gemini`), `vault_secret_id`, `key_hint`, `is_active`, `last_validated_at` | Per-user BYOK AI key metadata (plaintext secrets live in Supabase Vault; strictly private to `user_id`) |
| `research_runs` | `id uuid` | `tree_id`, `created_by`, `person_id`, `provider`, `model`, `status`, `prompt_version`, `error_message`, `started_at`, `completed_at` | Cloud AI research job queue and lifecycle records |
| `research_proposals` | `id uuid` | `run_id`, `tree_id`, `created_by`, `person_id`, `proposal jsonb`, `confidence_score`, `status` (`draft`/`submitted`/`dismissed`), `suggestion_id` | Private AI research drafts visible only to their creator before submission as `suggestions` |
| `tree_connections` | `id uuid` | `source_tree_id`, `target_tree_id`, `source_person_id`, `target_person_id`, `match_score`, `match_details jsonb`, `status`, `source_decided_by`, `target_decided_by` | Mutual-consent cross-tree connection matches between deceased ancestors |

## Roles & Row Level Security (RLS)

All 14 tables have RLS enabled. Direct table privileges are revoked from `anon` and granted to `authenticated`, with per-tree access strictly enforced by RLS policies and `SECURITY DEFINER` helper functions (`tree_role(tree_id)`, `can_read_tree(tree_id)`, `can_edit_tree(tree_id)`, `is_tree_owner(tree_id)`). Per-tree roles (`viewer` / `editor` / `owner`) map to the UI roles (`viewer` / `member` / `admin`):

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
| `list_tree_members(p_tree_id)` | `authenticated` (member check inside) | Returns tree members with profile display details (`email` exposed only to tree owners or for the caller's own row). |
| `get_invite_preview(p_code)` | `anon`, `authenticated` | Returns safe public metadata (`tree_id`, `tree_name`, `role`, `person_count`, `inviter_name`) for an active shareable invite code without leaking living-person data. |
| `accept_tree_invite(p_code)` | `authenticated` | Validates an active invite code, adds or upgrades the caller's `tree_members` row (never downgrading an existing higher role), increments `uses_count`, and marks the profile registered. |
| `upsert_user_api_key(p_provider, p_api_key, p_use_by_default)` | `authenticated` | Encrypts and stores/updates a personal Anthropic, OpenAI, or Gemini key in `vault.secrets`, updates `user_api_keys` metadata, and returns masked metadata only (never the plaintext key). |
| `delete_user_api_key(p_provider)` | `authenticated` | Deletes the caller's `user_api_keys` row and purges the corresponding `vault.secrets` entry. |
| `set_user_api_key_default(p_provider, p_use_by_default)` | `authenticated` | Toggles whether a connected provider is enabled by default for new AI research runs. |
| `validate_user_api_key(p_provider)` | `authenticated` | Verifies the caller's Vault secret exists and matches provider key format, updates `last_validated_at`, and returns status without exposing the secret. |
| `update_my_profile(p_display_name, p_avatar_url, p_preferred_lang, p_notification_prefs)` | `authenticated` | Safely updates the caller's own display name, avatar URL, preferred UI language, and notification preferences without allowing role or `person_id` changes. |
| `is_system_admin()` / `system_admin_overview()` / `system_admin_logs(...)` | `authenticated` (`system_admins` check inside) | Platform-level System Admin check, live global platform metrics across all trees/users/jobs/connections, and filterable/searchable privacy-preserving audit logs. |
| `system_admin_list_prompts(...)` / `system_admin_save_prompt(...)` / `system_admin_activate_prompt(...)` | `authenticated` (`system_admins` check inside) | Lists, versions, validates (mandatory living-people rule & placeholders), activates, and rolls back AI research prompt templates with automatic `audit_logs` entries. |
| `system_admin_list_jobs(...)` / `system_admin_cancel_or_requeue_job(...)` / `system_admin_set_tree_suspension(...)` / `system_admin_set_user_suspension(...)` / `system_admin_revoke_invite(...)` / `system_admin_set_tree_quota(...)` / `system_admin_takedown_tree(...)` / `system_admin_gdpr_purge_user_keys(...)` | `authenticated` (`system_admins` check inside) | Operator job controls, immediate tree/user suspension, invite revocation, quota overrides, and GDPR/takedown cascade cleanup; every action requires a reason and appends an immutable `audit_logs` entry. |
| `start_research_run(...)` / `stop_research_run(...)` / `submit_research_proposal_as_suggestion(...)` / `dismiss_research_proposal(...)` | `authenticated` (tree membership & personal Vault key check inside) | Queues/stops per-member AI research runs (recording active `prompt_version_id`) and converts private `research_proposals` into standard tree `suggestions`. |

## Supabase Storage (`photos` Bucket)

- **Bucket:** `photos` (`public = true`), storing uploaded portraits, documents, and research source copies under `tree_id`-scoped paths (`trees/<tree_id>/<personId>/<uuid>.jpg` and `trees/<tree_id>/docs/<personId>/<uuid>.<ext>`) with randomized filenames so URLs are unguessable. Legacy Tree #1 paths without a `trees/` prefix continue resolving to Tree #1 via `public.storage_tree_id(name)`.
- **Storage RLS Policies (`storage.objects`):**
  - `members upload photos`: `INSERT` allowed for `authenticated` where `public.can_edit_tree(public.storage_tree_id(name))`.
  - `admins delete photos` / `admins list photos`: `DELETE` and `SELECT` allowed for `authenticated` where `public.is_tree_owner(public.storage_tree_id(name))`.

## Frontend Data Access Layer

- **Cloud Store (`src/data/cloudStore.ts`):** Tracks `activeTreeId` (defaulting to Tree #1 `DEFAULT_TREE_ID`, persisted in `prefs`) and exposes `listMyTrees()` / `setActiveTreeId()`. Scopes all tree loads (`load`, `loadGuest`), saves, Storage uploads, `suggestions`, `findings`, `finding_decisions`, and `pending_users` queries by `activeTreeId`. When a signed-in user belongs to multiple trees, `AccountMenu` renders a tree switcher that reloads data and updates effective permissions for the selected tree.
- **Local Store (`src/data/store.ts` & `src/data/localSeed.ts`):** Browser-only `localStorage` persistence used when `VITE_BACKEND=local` or when Supabase env vars are unset. Reads optional gitignored `src/data/*.local.json` files during local development (stripped to `null` in production builds by `vite.config.ts`).

## Planned Database Evolution

- **Automated Migrations (Issue `#1`):** Supabase CLI migrations (`supabase/migrations/`), `supabase/config.toml`, and synthetic `supabase/seed.sql` are established for local dev and isolated `develop`/`production` Supabase projects (Issue `#4`).
- **Multi-Tree Schema (Phase 0, Issue `#22`):** Implemented in `supabase/migrations/20261220124907_multi_tree_isolation.sql` with `tree_id` isolation across Postgres and Storage, Tree #1 migration, and frontend active tree switcher.
- **GDPR Self-Service Deletion & Privacy Access Audit Logs (Issue `#31`):**
  - `privacy_access_logs` table (RLS-restricted to tree owners and system admins) with `record_privacy_access(p_tree_id, p_action, p_details)` and `list_privacy_access_logs(p_tree_id, p_limit)` RPCs for tracking tree exports, living-data access, and cross-tree privacy checks.
  - `delete_my_tree(p_tree_id)` (owner-only) cascades DB rows and `storage.objects` under `trees/<id>/%`.
  - `delete_my_account()` purges the caller's `user_api_keys` and `vault.secrets`, deletes sole-owned trees and their Storage objects, and removes the caller's `auth.users` row.
- **Self-Service Tree Creation (Issue `#23`):** `create_my_tree(p_name, p_people, p_unions, p_home_person_id, p_visibility)` atomically creates a new tree owned by `auth.uid()`, inserts initial people/unions (from the 3-step wizard or browser GEDCOM import), stamps `profiles.registered_at`, and records a `tree.self_service_created` audit event.
- **10-Language Profile Preference (Issue `#29`):** `profiles.preferred_lang` and `update_my_profile()` support all 10 UI languages (`en`, `he`, `fr`, `es`, `pt`, `de`, `ru`, `ar`, `ja`, `zh`).
- **Automated Multi-Tenant RLS Security Tests (Phase 0, Issue `#35`):** [`scripts/test-rls.mjs`](../scripts/test-rls.mjs) (`npm run test:rls`) verifies `anon`, `outsider`, `viewer`, `editor`, and `owner` permissions across all tables, `guest_tree()` living-person & `fromSource` privacy filtering, `user_api_keys` & Vault isolation, `tree_id`-scoped Storage policies, and GDPR self-service deletion & privacy access logs against live local Supabase in CI.
