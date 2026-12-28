-- =====================================================================
-- Issue #37: Background Worker Runtime & AI Job Lifecycle Architecture
--
-- Adds durable job queue semantics, exponential backoff retries,
-- per-step & overall timeouts, heartbeat & stuck-job sweeper recovery,
-- graceful cancellation, idempotent proposal writes, token/spend
-- accounting, and operator alerting (`worker_alerts`).
-- =====================================================================

-- ---------- 1. Extend research_runs with lifecycle columns ------------

alter table public.research_runs
  add column if not exists attempt_count int not null default 0 check (attempt_count >= 0),
  add column if not exists max_retries int not null default 3 check (max_retries >= 0 and max_retries <= 10),
  add column if not exists next_retry_at timestamptz,
  add column if not exists heartbeat_at timestamptz,
  add column if not exists deadline_at timestamptz,
  add column if not exists step_timeout_ms int not null default 45000 check (step_timeout_ms >= 1000 and step_timeout_ms <= 300000),
  add column if not exists checkpoint_index int not null default 0 check (checkpoint_index >= 0),
  add column if not exists total_steps int not null default 0 check (total_steps >= 0),
  add column if not exists cancel_requested_at timestamptz,
  add column if not exists input_tokens bigint not null default 0 check (input_tokens >= 0),
  add column if not exists output_tokens bigint not null default 0 check (output_tokens >= 0),
  add column if not exists worker_id text;

create index if not exists idx_research_runs_claimable
  on public.research_runs (next_retry_at nulls first, created_at asc)
  where status = 'queued';

create index if not exists idx_research_runs_active_heartbeat
  on public.research_runs (heartbeat_at nulls first, started_at)
  where status = 'running';

-- ---------- 2. Idempotent proposal writes -----------------------------

alter table public.research_proposals
  add column if not exists idempotency_key text;

create unique index if not exists idx_research_proposals_idempotency
  on public.research_proposals (run_id, idempotency_key)
  where idempotency_key is not null;

-- ---------- 3. Operator alerting table (worker_alerts) ----------------

create table if not exists public.worker_alerts (
  id uuid primary key default gen_random_uuid(),
  job_type text not null check (job_type in ('research_run', 'connection_matcher', 'sweeper', 'other')),
  job_id text,
  tree_id uuid references public.trees(id) on delete set null,
  severity text not null default 'error' check (severity in ('warn', 'error', 'critical')),
  code text not null,
  message text not null,
  metadata jsonb not null default '{}'::jsonb,
  resolved_at timestamptz,
  resolved_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_worker_alerts_unresolved
  on public.worker_alerts (created_at desc)
  where resolved_at is null;

alter table public.worker_alerts enable row level security;

revoke all on public.worker_alerts from public, anon;
grant select, update on public.worker_alerts to authenticated;

drop policy if exists "system admins read worker_alerts" on public.worker_alerts;
create policy "system admins read worker_alerts" on public.worker_alerts
  for select to authenticated
  using (public.is_system_admin());

drop policy if exists "system admins update worker_alerts" on public.worker_alerts;
create policy "system admins update worker_alerts" on public.worker_alerts
  for update to authenticated
  using (public.is_system_admin())
  with check (public.is_system_admin());

-- ---------- 4. Worker alert helper RPC --------------------------------

create or replace function public.record_worker_alert(
  p_job_type text,
  p_job_id text,
  p_tree_id uuid,
  p_severity text,
  p_code text,
  p_message text,
  p_metadata jsonb default '{}'::jsonb
) returns public.worker_alerts
language plpgsql security definer set search_path = public as $$
declare
  row_out public.worker_alerts;
  audit_sev text := case when p_severity in ('warn', 'error') then p_severity else 'error' end;
begin
  insert into public.worker_alerts (job_type, job_id, tree_id, severity, code, message, metadata)
  values (
    coalesce(nullif(p_job_type, ''), 'other'),
    p_job_id,
    p_tree_id,
    case when p_severity in ('warn', 'error', 'critical') then p_severity else 'error' end,
    coalesce(nullif(p_code, ''), 'worker_error'),
    left(coalesce(p_message, 'Worker error'), 1000),
    coalesce(p_metadata, '{}'::jsonb)
  )
  returning * into row_out;

  perform public.record_audit_event(
    'worker.alert.' || row_out.code,
    audit_sev,
    p_tree_id,
    p_job_id,
    jsonb_build_object(
      'alert_id', row_out.id,
      'job_type', row_out.job_type,
      'severity', row_out.severity,
      'code', row_out.code
    ) || coalesce(p_metadata, '{}'::jsonb)
  );

  return row_out;
end $$;

-- ---------- 5. Atomic queue claim, heartbeat, usage & idempotent write -

create or replace function public.claim_next_research_run(
  p_worker_id text,
  p_run_id uuid default null,
  p_overall_timeout_minutes int default 15
) returns public.research_runs
language plpgsql security definer set search_path = public as $$
declare
  claimed_id uuid;
  row_out public.research_runs;
  timeout_mins int := greatest(1, least(coalesce(p_overall_timeout_minutes, 15), 120));
begin
  select id into claimed_id
    from public.research_runs
   where status = 'queued'
     and cancel_requested_at is null
     and (next_retry_at is null or next_retry_at <= now())
     and (p_run_id is null or id = p_run_id)
   order by next_retry_at nulls first, created_at asc
   limit 1
   for update skip locked;

  if claimed_id is null then
    return null;
  end if;

  update public.research_runs
     set status = 'running',
         worker_id = coalesce(nullif(btrim(p_worker_id), ''), 'edge-worker'),
         attempt_count = attempt_count + 1,
         started_at = coalesce(started_at, now()),
         heartbeat_at = now(),
         next_retry_at = null,
         deadline_at = coalesce(deadline_at, now() + make_interval(mins => timeout_mins))
   where id = claimed_id
  returning * into row_out;

  return row_out;
end $$;

create or replace function public.heartbeat_research_run(
  p_run_id uuid,
  p_checkpoint_index int default null,
  p_total_steps int default null,
  p_progress_pct int default null,
  p_log_message text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cur public.research_runs;
begin
  select * into cur
    from public.research_runs
   where id = p_run_id
   for update;

  if not found then
    return jsonb_build_object('found', false, 'status', 'missing', 'cancel_requested', true, 'deadline_exceeded', false);
  end if;

  if cur.status = 'cancelled' or cur.cancel_requested_at is not null then
    return jsonb_build_object(
      'found', true,
      'status', 'cancelled',
      'cancel_requested', true,
      'deadline_exceeded', false
    );
  end if;

  update public.research_runs
     set heartbeat_at = now(),
         checkpoint_index = coalesce(p_checkpoint_index, checkpoint_index),
         total_steps = coalesce(p_total_steps, total_steps),
         progress_pct = case
           when p_progress_pct is null then progress_pct
           else greatest(0, least(100, p_progress_pct))
         end,
         activity_log = case
           when p_log_message is not null and btrim(p_log_message) <> '' then
             activity_log || jsonb_build_array(jsonb_build_object('at', now(), 'message', p_log_message))
           else activity_log
         end
   where id = p_run_id
  returning * into cur;

  return jsonb_build_object(
    'found', true,
    'status', cur.status,
    'cancel_requested', (cur.status = 'cancelled' or cur.cancel_requested_at is not null),
    'deadline_exceeded', (cur.deadline_at is not null and cur.deadline_at <= now())
  );
end $$;

create or replace function public.record_research_run_usage(
  p_run_id uuid,
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_spend_usd numeric
) returns void
language plpgsql security definer set search_path = public as $$
declare
  in_tok bigint := greatest(0, coalesce(p_input_tokens, 0));
  out_tok bigint := greatest(0, coalesce(p_output_tokens, 0));
  spend numeric(10,4) := greatest(0, coalesce(p_spend_usd, 0))::numeric(10,4);
  run_row public.research_runs;
begin
  update public.research_runs
     set input_tokens = input_tokens + in_tok,
         output_tokens = output_tokens + out_tok,
         estimated_spend_usd = estimated_spend_usd + spend
   where id = p_run_id
  returning * into run_row;

  if found and spend > 0 then
    update public.user_api_keys
       set estimated_spend_usd = estimated_spend_usd + spend,
           updated_at = now()
     where user_id = run_row.created_by
       and provider = run_row.provider;
  end if;
end $$;

create or replace function public.upsert_research_proposal_idempotent(
  p_run_id uuid,
  p_tree_id uuid,
  p_created_by uuid,
  p_person_id text,
  p_idempotency_key text,
  p_confidence_score int,
  p_proposal jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  inserted_id uuid;
  existing_id uuid;
  clean_key text := nullif(btrim(coalesce(p_idempotency_key, '')), '');
  clamped_score int := greatest(0, least(100, coalesce(p_confidence_score, 65)));
begin
  insert into public.research_proposals (
    run_id, tree_id, created_by, person_id, idempotency_key,
    confidence_score, proposal, status
  )
  values (
    p_run_id, p_tree_id, p_created_by, p_person_id, clean_key,
    clamped_score, coalesce(p_proposal, '{}'::jsonb), 'draft'
  )
  on conflict (run_id, idempotency_key) where idempotency_key is not null
  do nothing
  returning id into inserted_id;

  if inserted_id is not null then
    return jsonb_build_object('id', inserted_id, 'inserted', true);
  end if;

  select id into existing_id
    from public.research_proposals
   where run_id = p_run_id and idempotency_key = clean_key
   limit 1;

  return jsonb_build_object('id', existing_id, 'inserted', false);
end $$;

create or replace function public.fail_or_retry_research_run(
  p_run_id uuid,
  p_error_message text,
  p_retryable boolean default true,
  p_backoff_seconds int default null
) returns public.research_runs
language plpgsql security definer set search_path = public as $$
declare
  cur public.research_runs;
  row_out public.research_runs;
  delay_secs int;
  clean_err text := left(coalesce(nullif(btrim(p_error_message), ''), 'Unknown worker error'), 1000);
begin
  select * into cur
    from public.research_runs
   where id = p_run_id
   for update;

  if not found then
    raise exception 'Research run not found: %', p_run_id;
  end if;

  -- Never overwrite a cancelled or already completed run
  if cur.status in ('cancelled', 'completed') then
    return cur;
  end if;

  if p_retryable
     and cur.attempt_count < cur.max_retries
     and (cur.deadline_at is null or cur.deadline_at > now())
  then
    -- Exponential backoff: 15s, 45s, 135s... capped at 900s (or caller override)
    delay_secs := coalesce(
      p_backoff_seconds,
      least(900, (15 * power(3, greatest(0, cur.attempt_count - 1)))::int)
    );

    update public.research_runs
       set status = 'queued',
           error_message = clean_err,
           next_retry_at = now() + make_interval(secs => greatest(5, delay_secs)),
           heartbeat_at = now(),
           activity_log = activity_log || jsonb_build_array(
             jsonb_build_object(
               'at', now(),
               'message', 'Transient error (attempt ' || cur.attempt_count || '/' || cur.max_retries || '); retrying in ' || delay_secs || 's: ' || clean_err
             )
           )
     where id = p_run_id
    returning * into row_out;

    return row_out;
  end if;

  update public.research_runs
     set status = 'failed',
         error_message = clean_err,
         completed_at = now(),
         heartbeat_at = now(),
         activity_log = activity_log || jsonb_build_array(
           jsonb_build_object('at', now(), 'message', 'Failed: ' || clean_err)
         )
   where id = p_run_id
  returning * into row_out;

  perform public.record_worker_alert(
    'research_run',
    row_out.id::text,
    row_out.tree_id,
    'error',
    case when cur.attempt_count >= cur.max_retries then 'max_retries_exceeded' else 'worker_crash' end,
    clean_err,
    jsonb_build_object(
      'provider', row_out.provider,
      'attempt_count', row_out.attempt_count,
      'max_retries', row_out.max_retries
    )
  );

  return row_out;
end $$;

-- ---------- 6. Stuck-job recovery sweeper -----------------------------

create or replace function public.sweep_stuck_research_runs(
  p_stale_seconds int default 120
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  stale_secs int := greatest(30, least(coalesce(p_stale_seconds, 120), 3600));
  rec record;
  swept int := 0;
  requeued int := 0;
  failed int := 0;
  is_deadline boolean;
begin
  for rec in
    select *
      from public.research_runs
     where status = 'running'
       and (
         (deadline_at is not null and deadline_at <= now())
         or coalesce(heartbeat_at, started_at, created_at) < now() - make_interval(secs => stale_secs)
       )
     for update skip locked
  loop
    swept := swept + 1;
    is_deadline := (rec.deadline_at is not null and rec.deadline_at <= now());

    if not is_deadline and rec.attempt_count < rec.max_retries then
      update public.research_runs
         set status = 'queued',
             next_retry_at = now() + interval '15 seconds',
             error_message = 'Stale worker heartbeat detected; requeued by sweeper',
             activity_log = activity_log || jsonb_build_array(
               jsonb_build_object('at', now(), 'message', 'Stuck worker detected by sweeper; requeuing run')
             )
       where id = rec.id;
      requeued := requeued + 1;

      perform public.record_worker_alert(
        'research_run',
        rec.id::text,
        rec.tree_id,
        'warn',
        'stuck_job_requeued',
        'Stale worker heartbeat detected; requeued automatically',
        jsonb_build_object('attempt_count', rec.attempt_count, 'worker_id', rec.worker_id)
      );
    else
      update public.research_runs
         set status = 'failed',
             completed_at = now(),
             error_message = case
               when is_deadline then 'Overall research run timeout exceeded'
               else 'Worker abandoned run after maximum retries'
             end,
             activity_log = activity_log || jsonb_build_array(
               jsonb_build_object(
                 'at', now(),
                 'message', case when is_deadline then 'Timed out (overall deadline exceeded)' else 'Marked failed by stuck-job sweeper' end
               )
             )
       where id = rec.id;
      failed := failed + 1;

      perform public.record_worker_alert(
        'research_run',
        rec.id::text,
        rec.tree_id,
        'error',
        'stuck_job_timeout',
        case when is_deadline then 'Overall research run timeout exceeded' else 'Worker abandoned run after maximum retries' end,
        jsonb_build_object('attempt_count', rec.attempt_count, 'worker_id', rec.worker_id, 'deadline_exceeded', is_deadline)
      );
    end if;
  end loop;

  return jsonb_build_object(
    'swept_count', swept,
    'requeued_count', requeued,
    'failed_count', failed
  );
end $$;

-- ---------- 7. Update cancellation & System Admin RPCs ----------------

create or replace function public.stop_research_run(p_run_id uuid) returns public.research_runs
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  row_out public.research_runs;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  update public.research_runs
     set status = 'cancelled',
         cancel_requested_at = coalesce(cancel_requested_at, now()),
         completed_at = coalesce(completed_at, now()),
         activity_log = activity_log || jsonb_build_array(
           jsonb_build_object('at', now(), 'message', 'Stopped by user (existing proposals preserved)')
         )
   where id = p_run_id
     and (created_by = uid or public.is_tree_owner(tree_id))
     and status in ('queued', 'running')
  returning * into row_out;

  if not found then
    raise exception 'Active research run not found or permission denied';
  end if;

  return row_out;
end $$;

create or replace function public.system_admin_cancel_or_requeue_job(
  p_run_id uuid,
  p_action text,
  p_reason text
) returns public.research_runs
language plpgsql security definer set search_path = public as $$
declare
  clean_reason text := btrim(coalesce(p_reason, ''));
  row_out public.research_runs;
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if length(clean_reason) < 3 then
    raise exception 'A reason note is required';
  end if;
  if p_action not in ('cancel', 'requeue') then
    raise exception 'Invalid job action: %', p_action;
  end if;

  if p_action = 'cancel' then
    update public.research_runs
       set status = 'cancelled',
           cancel_requested_at = coalesce(cancel_requested_at, now()),
           error_message = 'Cancelled by system admin: ' || clean_reason,
           completed_at = now(),
           activity_log = activity_log || jsonb_build_array(
             jsonb_build_object('at', now(), 'message', 'Cancelled by system admin: ' || clean_reason)
           )
     where id = p_run_id
    returning * into row_out;
  else
    update public.research_runs
       set status = 'queued',
           attempt_count = 0,
           next_retry_at = null,
           cancel_requested_at = null,
           heartbeat_at = null,
           deadline_at = null,
           error_message = null,
           started_at = null,
           completed_at = null,
           activity_log = activity_log || jsonb_build_array(
             jsonb_build_object('at', now(), 'message', 'Requeued by system admin: ' || clean_reason)
           )
     where id = p_run_id
    returning * into row_out;
  end if;

  if not found then
    raise exception 'Research run not found';
  end if;

  perform public.record_audit_event(
    case when p_action = 'cancel' then 'moderation.job_cancelled' else 'moderation.job_requeued' end,
    'warn',
    row_out.tree_id,
    row_out.id::text,
    jsonb_build_object('action', p_action, 'reason', clean_reason)
  );

  return row_out;
end $$;

create or replace function public.system_admin_list_alerts(
  p_unresolved_only boolean default true,
  p_limit int default 50
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  lim int := greatest(1, least(coalesce(p_limit, 50), 200));
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  return coalesce((
    select jsonb_agg(row_to_json(t))
    from (
      select id, job_type, job_id, tree_id, severity, code, message, metadata, resolved_at, resolved_by, created_at
      from public.worker_alerts
      where (not p_unresolved_only or resolved_at is null)
      order by created_at desc
      limit lim
    ) t
  ), '[]'::jsonb);
end $$;

create or replace function public.system_admin_resolve_alert(p_alert_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  update public.worker_alerts
     set resolved_at = coalesce(resolved_at, now()),
         resolved_by = coalesce(resolved_by, uid)
   where id = p_alert_id;

  if not found then
    raise exception 'Worker alert not found';
  end if;

  return jsonb_build_object('alert_id', p_alert_id, 'resolved', true);
end $$;

create or replace function public.system_admin_sweep_stuck_jobs(
  p_stale_seconds int default 120
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  return public.sweep_stuck_research_runs(p_stale_seconds);
end $$;

-- ---------- 8. Permissions --------------------------------------------

revoke execute on function public.record_worker_alert(text, text, uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke execute on function public.claim_next_research_run(text, uuid, int) from public, anon, authenticated;
revoke execute on function public.heartbeat_research_run(uuid, int, int, int, text) from public, anon, authenticated;
revoke execute on function public.record_research_run_usage(uuid, bigint, bigint, numeric) from public, anon, authenticated;
revoke execute on function public.upsert_research_proposal_idempotent(uuid, uuid, uuid, text, text, int, jsonb) from public, anon, authenticated;
revoke execute on function public.fail_or_retry_research_run(uuid, text, boolean, int) from public, anon, authenticated;
revoke execute on function public.sweep_stuck_research_runs(int) from public, anon, authenticated;

grant execute on function public.record_worker_alert(text, text, uuid, text, text, text, jsonb) to service_role;
grant execute on function public.claim_next_research_run(text, uuid, int) to service_role;
grant execute on function public.heartbeat_research_run(uuid, int, int, int, text) to service_role;
grant execute on function public.record_research_run_usage(uuid, bigint, bigint, numeric) to service_role;
grant execute on function public.upsert_research_proposal_idempotent(uuid, uuid, uuid, text, text, int, jsonb) to service_role;
grant execute on function public.fail_or_retry_research_run(uuid, text, boolean, int) to service_role;
grant execute on function public.sweep_stuck_research_runs(int) to service_role;

revoke execute on function public.system_admin_list_alerts(boolean, int) from public, anon;
revoke execute on function public.system_admin_resolve_alert(uuid) from public, anon;
revoke execute on function public.system_admin_sweep_stuck_jobs(int) from public, anon;

grant execute on function public.system_admin_list_alerts(boolean, int) to authenticated;
grant execute on function public.system_admin_resolve_alert(uuid) to authenticated;
grant execute on function public.system_admin_sweep_stuck_jobs(int) to authenticated;
