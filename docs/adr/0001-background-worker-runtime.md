# ADR 0001: Background Worker Runtime & AI Job Lifecycle Architecture

- **Status:** Accepted
- **Date:** 2026-12-22
- **Issue:** `#37` — Background worker runtime & AI job lifecycle architecture
- **Related:** `#26` (Cloud AI Research Engine), `#27` (Gemini Engine & Multi-Model Merge), `#28` (Nightly Cross-Tree Connection Finder), `#5` (`[Deferred]` Cloudflare Workers)

## Context

Cloud AI research runs (`research_runs`) and future nightly cross-tree connection jobs execute multi-minute, multi-step workflows:

1. Loading deceased-only ancestor targets (strictly excluding living individuals).
2. Decrypting the runner's personal BYOK API key from Supabase Vault (`vault.decrypted_secrets`).
3. Performing multiple outbound LLM and web-search/PDF-archiving calls per ancestor.
4. Writing idempotent `research_proposals` and accounting for token usage and estimated USD spend.

Standard short-lived HTTP request handlers cannot safely execute 10+ minute workflows without risking silent wall-clock termination, duplicate proposal writes, orphaned `running` rows, or unmonitored crashes. Furthermore, Cloudflare Workers (`#5`) is currently deferred while the app hosts statically on GitHub Pages with Supabase as the sole backend.

## Decision

We adopt a **Postgres-Backed Durable Job Queue + Resumable Supabase Edge Function Worker** architecture as our Phase 1 production runtime, designed with a zero-schema-change migration path to **Cloudflare Workflows** once `#5` is activated:

1. **Durable Queue & State Machine in PostgreSQL (`public.research_runs`):**
   - Lifecycle states: `queued` → `running` → `completed` | `failed` | `cancelled`.
   - Atomic job claiming via `claim_next_research_run()` using `SELECT ... FOR UPDATE SKIP LOCKED`, preventing double-execution across concurrent worker invocations.
   - Checkpointed progress (`checkpoint_index`, `total_steps`) so a long-running 10+ minute job can safely yield before an Edge Function wall-clock slice expires and resume from the next ancestor without redoing completed work.
2. **Retries, Exponential Backoff & Timeouts:**
   - Transient provider errors (HTTP `429`, `5xx`, network timeouts) retry with capped exponential backoff (`next_retry_at`) up to `max_retries` (default `3`).
   - Every outbound provider request uses a per-step `AbortSignal.timeout(step_timeout_ms)` (default `45s`).
   - Every run enforces an overall `deadline_at` (default `15` minutes) and emits periodic `heartbeat_at` updates.
3. **Stuck-Job Recovery Sweeper:**
   - `sweep_stuck_research_runs()` detects `running` jobs whose `heartbeat_at` is stale (> 120s) or whose `deadline_at` has elapsed, requeuing retryable runs or marking exhausted runs `failed` and raising an operator alert.
   - Invokable by `pg_cron`, a scheduled GitHub Actions / Cloudflare Cron trigger, or a System Admin in the Moderation dashboard.
4. **Graceful Cancellation:**
   - User **Stop** (`stop_research_run`) and System Admin cancel (`system_admin_cancel_or_requeue_job`) stamp `cancel_requested_at = now()` and transition status to `cancelled`.
   - The worker checks `cancel_requested` on every heartbeat before each provider call, halting immediately while preserving all `research_proposals` already written.
5. **Idempotent Proposal Writes & Token/Spend Accounting:**
   - `research_proposals` carries a per-run `idempotency_key` (`UNIQUE (run_id, idempotency_key) WHERE idempotency_key IS NOT NULL`), enforced via `upsert_research_proposal_idempotent()`. Retrying a step or resuming a chunked run never duplicates proposals.
   - `record_research_run_usage()` atomically increments `input_tokens`, `output_tokens`, and `estimated_spend_usd` on both `research_runs` and `user_api_keys`.
6. **Error Tracking & Operator Alerting (`public.worker_alerts`):**
   - Crashed workers, stuck-job timeouts, exhausted retries, and failed nightly connection jobs insert rows into `public.worker_alerts` (RLS-restricted to `system_admins`) and `public.audit_logs`.
   - Optionally dispatches a privacy-safe JSON webhook (`WORKER_ALERT_WEBHOOK_URL`) containing only job IDs, error codes, and counts (never personal names or API keys).

## Alternatives Considered

| Option | Pros | Cons | Verdict |
|---|---|---|---|
| **Supabase Postgres Queue + Chunked Edge Function** | Zero new infrastructure; native `service_role` access to Supabase Vault; works while `#5` is deferred; transactional `SKIP LOCKED` | Edge Function wall-clock per invocation requires chunked checkpointing for 10+ min runs | **Selected for Phase 1** |
| **Cloudflare Workflows / Queues** | Native multi-minute durable step execution and automatic retries | Blocked on `#5` (Cloudflare Workers setup); requires cross-cloud service-role bridge to Supabase Vault | **Target Phase 2 upgrade** (reuses exact same Postgres state & RPCs) |
| **Dedicated Worker Host (Fly.io / Cloud Run)** | Unrestricted wall-clock and native PDF/headless tooling | Adds container ops, billing, secret sync, and another deployment surface | Deferred unless heavy PDF/OCR workloads exceed Edge limits |

## Consequences

- **Positive:** Immediate reliability for `#26`, `#27`, and `#28` with zero extra hosting accounts or secrets; all state transitions, retries, token accounting, and alerts are auditable in Postgres.
- **Trade-off:** Very large tree-wide research runs execute in resumable checkpoints rather than a single monolithic HTTP process; the worker self-requeues with `checkpoint_index` when approaching the per-invocation slice budget.
- **Migration Path:** When Cloudflare Workers (`#5`) is enabled, a Cloudflare Workflow can invoke the exact same Postgres RPCs (`claim_next_research_run`, `heartbeat_research_run`, `upsert_research_proposal_idempotent`, `record_research_run_usage`) with zero database redesign.
