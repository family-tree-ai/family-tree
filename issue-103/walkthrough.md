# Issue #103 Walkthrough — AI Calls Log & Live Status Inspector

## Summary

Implemented the **AI Calls Log & Live Status Inspector** (`feat/103-ai-calls-log-inspector`), giving signed-in users real-time visibility into every BYOK AI provider call made on their behalf while strictly protecting internal prompt templates and system instructions.

## Changes Implemented

### 1. Database Schema, RLS & RPCs (`supabase/migrations/20270101151000_ai_call_logs.sql`)
- Created `public.ai_call_logs` with **zero prompt or raw-request columns** (defense-in-depth at the schema level), indexed by `(user_id, created_at desc)`, partial active-call index `(user_id, created_at desc) WHERE status IN ('queued', 'in_progress', 'retrying')`, `parent_job_id`, and `tree_id`.
- Enabled strict per-user read-only RLS (`(select auth.uid()) = user_id` for `SELECT` only; direct client `INSERT`/`UPDATE`/`DELETE` blocked).
- Added `public.ai_call_logs` to the `supabase_realtime` publication and ensured GDPR cascade cleanup via `ON DELETE CASCADE` on `auth.users` and `public.trees`.
- Added DB-level `sanitize_ai_call_input_summary(jsonb)` to strip any disallowed prompt/template/secret keys from `input_summary`.
- Added user-scoped RPCs (`list_my_ai_calls`, `get_my_ai_call_detail`, `get_my_active_ai_calls`), `service_role`-only Edge Function RPCs (`service_create_ai_call_log`, `service_update_ai_call_log`), and cancellation propagation inside `stop_research_run`.

### 2. Server-Side Edge Function Instrumentation
- Created shared helper `supabase/functions/_shared/aiCallLog.ts` (model lookup, USD spend estimation, secret/stack-trace error sanitization, prompt-free logging wrappers).
- Instrumented `supabase/functions/research-worker/index.ts` to record live `in_progress` → `retrying` → `succeeded` / `failed` / `timed_out` entries per ancestor call, with prompt-free `input_summary` (`targetType`, `personCount`, `livingPeopleExcluded`, `fieldsShared`).
- Instrumented `supabase/functions/analyze-upload/index.ts` to record per-file vision/PDF/text analysis calls, capturing token usage from Anthropic, OpenAI, and Google Gemini responses along with file metadata and living-details redaction flags.

### 3. Frontend Data Layer, UI & Live Status
- Added pure helpers and client defense-in-depth prompt-key stripping in `src/lib/aiCallLogs.ts` (+ 7 unit tests in `src/lib/aiCallLogs.test.ts`).
- Added `listMyAiCalls`, `getMyAiCallDetail`, `getMyActiveAiCalls`, and `subscribeMyAiCalls` (Supabase Realtime) in `src/data/cloudStore.ts`.
- Built `src/components/AiCallsLogPanel.tsx`, `src/components/ActiveAiCallsPill.tsx`, and `src/styles/ai-calls.css` using Botanical Workspace tokens:
  - **Settings → AI Calls** tab with live **Call in Progress** banner (pulsing dot, elapsed `MM:SS` timer, stage label, Stop run action), 30-day KPI strip, status/provider/feature/search filters, Desktop split-pane Call Inspector, Mobile (`<= 720px`) master/detail inspector with Back navigation, **"What Data Was Shared"** chips, and the explicit prompt-protection lock notice.
  - Global inline top-bar **`AI calls active`** pill (zero FABs) with anchored live status popover when 1+ calls are active.
  - Quick **"View call log"** shortcuts from `Settings → AI Keys`, `ResearchRunnerModal`, and `AiFileUploadView`.
- Added translations across `he`, `en`, `fr` (`src/lib/i18n.ts`) and core keys across `es`, `pt`, `de`, `ru`, `ar`, `ja`, `zh` (`src/lib/i18nExtra.ts`), plus `lock`, `refresh`, and `history` icons in `Icons.tsx` / `index.html`.
- Updated living documentation in `docs/features.md`, `docs/pages-and-ui.md`, and `docs/database-and-api.md`, and added RLS security test suite Section 20 in `scripts/test-rls.mjs`.

## Verification Results

- **`npm run lint`:** Passed (0 errors).
- **`npm test`:** Passed (27 test files, 114 tests, including 7 new tests in `src/lib/aiCallLogs.test.ts`).
- **`npm run build`:** Passed (`tsc -b`, `tsc -p tsconfig.worker.json --noEmit`, `vite build`, and `check-dist.mjs` — 29 files, 0 private strings).
- **`npm run check-privacy`:** Passed (210 files scanned, 0 issues).
- **Browser Verification (Headless Chrome):** Verified live top-bar `AI call active (1)` pill + popover, Desktop split-pane (`1280×860`, Light & RTL with zero horizontal overflow), Mobile (`390×844`, Dark mode list & slide-in Call Inspector with Back header), and 0 runtime exceptions.
- **RLS Verification (`scripts/test-rls.mjs`):** Added Section 20 covering direct client write denial, strict cross-user isolation (even tree owners cannot read another user's call logs), DB-level prompt key stripping, and `service_role` lifecycle RPCs (executed automatically in CI against live local Supabase).

## Post-Merge Fix (`fix/103-realtime-multiplex`)
- Fixed `Uncaught Error: cannot add postgres_changes callbacks ... after subscribe()` when opening **Settings → AI Calls** while `App.tsx` already held a Realtime subscription for the same `userId`.
- Added `createAiCallsSubscriptionHub` in `src/lib/aiCallLogs.ts` to multiplex concurrent subscribers per `userId` onto a single reference-counted Realtime channel with unique sequence suffixes on recreate, wired into `cloudStore.subscribeMyAiCalls`.
- Added regression unit test in `src/lib/aiCallLogs.test.ts` (27 test files, 115 tests passing).
