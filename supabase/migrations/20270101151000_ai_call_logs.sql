-- =====================================================================
-- Issue #103: AI Calls Log & Live Status Inspector
--
-- Security & Privacy guarantees:
--   - `public.ai_call_logs` stores transparent, prompt-free metadata for
--     every BYOK AI provider call made on a user's behalf (Cloud AI
--     Research and AI File Upload Analysis).
--   - ZERO prompt exposure by design: this table intentionally has NO
--     prompt, system_prompt, template_body, or raw_request columns, and
--     `service_create_ai_call_log` strips any disallowed keys from
--     `input_summary` as defense in depth.
--   - Strict per-user RLS: authenticated users can ONLY SELECT their own
--     rows (`(select auth.uid()) = user_id`). Direct client INSERT,
--     UPDATE, and DELETE are blocked; only `service_role` Edge Functions
--     write lifecycle entries.
--   - GDPR cascade: `user_id` cascades on `auth.users` deletion and
--     `tree_id` cascades on `public.trees` deletion.
-- =====================================================================

-- ---------- 1. ai_call_logs table & indexes --------------------------

create table if not exists public.ai_call_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  tree_id uuid references public.trees (id) on delete cascade,
  feature text not null check (feature in ('research', 'file_upload')),
  parent_job_id uuid,
  target_person_id text,
  target_label text not null default '',
  provider text not null check (provider in ('anthropic', 'openai', 'gemini')),
  model text not null default '',
  key_hint text,
  tools_used text[] not null default '{}'::text[],
  status text not null default 'queued' check (
    status in ('queued', 'in_progress', 'retrying', 'succeeded', 'failed', 'cancelled', 'timed_out')
  ),
  stage_label text not null default '',
  attempt_number int not null default 1 check (attempt_number >= 1),
  max_attempts int not null default 1 check (max_attempts >= 1),
  http_status int,
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  estimated_spend_usd numeric(10, 6) not null default 0 check (estimated_spend_usd >= 0),
  proposals_count int not null default 0 check (proposals_count >= 0),
  input_summary jsonb not null default '{}'::jsonb,
  outcome_summary text,
  error_code text,
  error_message text,
  started_at timestamptz not null default now(),
  completed_at timestamptz,
  duration_ms int check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ai_call_logs_user_created
  on public.ai_call_logs (user_id, created_at desc);

create index if not exists idx_ai_call_logs_user_active
  on public.ai_call_logs (user_id, created_at desc)
  where status in ('queued', 'in_progress', 'retrying');

create index if not exists idx_ai_call_logs_parent_job
  on public.ai_call_logs (parent_job_id)
  where parent_job_id is not null;

create index if not exists idx_ai_call_logs_tree_id
  on public.ai_call_logs (tree_id)
  where tree_id is not null;

-- ---------- 2. Strict per-user RLS (read-only for authenticated) -----

revoke all on public.ai_call_logs from public, anon, authenticated;
grant select on public.ai_call_logs to authenticated;

alter table public.ai_call_logs enable row level security;

drop policy if exists "users read own ai_call_logs" on public.ai_call_logs;
create policy "users read own ai_call_logs" on public.ai_call_logs
  for select to authenticated
  using ((select auth.uid()) = user_id);

-- ---------- 3. Enable Supabase Realtime for live call updates --------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
         from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'ai_call_logs'
     )
  then
    alter publication supabase_realtime add table public.ai_call_logs;
  end if;
end $$;

-- ---------- 4. Prompt-free input_summary sanitizer helper ------------

create or replace function public.sanitize_ai_call_input_summary(p_raw jsonb)
returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(
    p_raw
      - 'prompt'
      - 'prompts'
      - 'system_prompt'
      - 'systemPrompt'
      - 'system_instruction'
      - 'systemInstruction'
      - 'rendered_prompt'
      - 'renderedPrompt'
      - 'template'
      - 'template_body'
      - 'messages'
      - 'contents'
      - 'raw_request'
      - 'rawRequest'
      - 'request_body'
      - 'requestBody'
      - 'api_key'
      - 'apiKey',
    '{}'::jsonb
  )
$$;

revoke execute on function public.sanitize_ai_call_input_summary(jsonb) from public, anon, authenticated;

-- ---------- 5. User-scoped read RPCs (strict auth.uid() isolation) ---

create or replace function public.list_my_ai_calls(
  p_status text default null,
  p_provider text default null,
  p_feature text default null,
  p_search text default null,
  p_tree_id uuid default null,
  p_limit int default 50,
  p_offset int default 0
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  lim int := greatest(1, least(coalesce(p_limit, 50), 200));
  off int := greatest(0, coalesce(p_offset, 0));
  q text := nullif(btrim(coalesce(p_search, '')), '');
  calls_json jsonb;
  summary_json jsonb;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    into calls_json
    from (
      select
        c.id,
        c.tree_id,
        coalesce(tr.name, '') as tree_name,
        c.feature,
        c.parent_job_id,
        c.target_person_id,
        c.target_label,
        c.provider,
        c.model,
        c.key_hint,
        c.tools_used,
        c.status,
        c.stage_label,
        c.attempt_number,
        c.max_attempts,
        c.http_status,
        c.input_tokens,
        c.output_tokens,
        c.estimated_spend_usd,
        c.proposals_count,
        c.input_summary,
        c.outcome_summary,
        c.error_code,
        c.error_message,
        c.started_at,
        c.completed_at,
        c.duration_ms,
        c.created_at,
        c.updated_at
      from public.ai_call_logs c
      left join public.trees tr on tr.id = c.tree_id
      where c.user_id = uid
        and (p_tree_id is null or c.tree_id = p_tree_id)
        and (
          p_status is null
          or p_status = ''
          or p_status = 'all'
          or (p_status = 'active' and c.status in ('queued', 'in_progress', 'retrying'))
          or (p_status = 'failed_or_cancelled' and c.status in ('failed', 'cancelled', 'timed_out'))
          or c.status = p_status
        )
        and (p_provider is null or p_provider = '' or p_provider = 'all' or c.provider = p_provider)
        and (p_feature is null or p_feature = '' or p_feature = 'all' or c.feature = p_feature)
        and (
          q is null
          or c.target_label ilike ('%' || q || '%')
          or c.model ilike ('%' || q || '%')
          or c.provider ilike ('%' || q || '%')
          or coalesce(c.outcome_summary, '') ilike ('%' || q || '%')
        )
      order by
        case when c.status in ('queued', 'in_progress', 'retrying') then 0 else 1 end asc,
        c.created_at desc
      limit lim offset off
    ) t;

  select jsonb_build_object(
    'active_count', count(*) filter (where c.status in ('queued', 'in_progress', 'retrying')),
    'running_count', count(*) filter (where c.status in ('queued', 'in_progress')),
    'retrying_count', count(*) filter (where c.status = 'retrying'),
    'total_30d', count(*) filter (where c.created_at >= now() - interval '30 days'),
    'succeeded_30d', count(*) filter (where c.created_at >= now() - interval '30 days' and c.status = 'succeeded'),
    'failed_30d', count(*) filter (where c.created_at >= now() - interval '30 days' and c.status in ('failed', 'timed_out')),
    'input_tokens_30d', coalesce(sum(c.input_tokens) filter (where c.created_at >= now() - interval '30 days'), 0),
    'output_tokens_30d', coalesce(sum(c.output_tokens) filter (where c.created_at >= now() - interval '30 days'), 0),
    'estimated_spend_usd_30d', coalesce(sum(c.estimated_spend_usd) filter (where c.created_at >= now() - interval '30 days'), 0)
  )
    into summary_json
    from public.ai_call_logs c
   where c.user_id = uid
     and (p_tree_id is null or c.tree_id = p_tree_id);

  return jsonb_build_object(
    'calls', calls_json,
    'summary', summary_json
  );
end $$;

create or replace function public.get_my_ai_call_detail(
  p_call_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  row_out jsonb;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select row_to_json(t)::jsonb into row_out
    from (
      select
        c.id,
        c.tree_id,
        coalesce(tr.name, '') as tree_name,
        c.feature,
        c.parent_job_id,
        c.target_person_id,
        c.target_label,
        c.provider,
        c.model,
        c.key_hint,
        c.tools_used,
        c.status,
        c.stage_label,
        c.attempt_number,
        c.max_attempts,
        c.http_status,
        c.input_tokens,
        c.output_tokens,
        c.estimated_spend_usd,
        c.proposals_count,
        c.input_summary,
        c.outcome_summary,
        c.error_code,
        c.error_message,
        c.started_at,
        c.completed_at,
        c.duration_ms,
        c.created_at,
        c.updated_at
      from public.ai_call_logs c
      left join public.trees tr on tr.id = c.tree_id
      where c.id = p_call_id
        and c.user_id = uid
    ) t;

  return row_out;
end $$;

create or replace function public.get_my_active_ai_calls()
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  calls_json jsonb;
  total_active int := 0;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select count(*) into total_active
    from public.ai_call_logs c
   where c.user_id = uid
     and c.status in ('queued', 'in_progress', 'retrying');

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
    into calls_json
    from (
      select
        c.id,
        c.tree_id,
        coalesce(tr.name, '') as tree_name,
        c.feature,
        c.parent_job_id,
        c.target_person_id,
        c.target_label,
        c.provider,
        c.model,
        c.key_hint,
        c.tools_used,
        c.status,
        c.stage_label,
        c.attempt_number,
        c.max_attempts,
        c.http_status,
        c.started_at,
        c.created_at,
        c.updated_at
      from public.ai_call_logs c
      left join public.trees tr on tr.id = c.tree_id
      where c.user_id = uid
        and c.status in ('queued', 'in_progress', 'retrying')
      order by c.created_at desc
      limit 10
    ) t;

  return jsonb_build_object(
    'count', total_active,
    'calls', calls_json
  );
end $$;

revoke execute on function public.list_my_ai_calls(text, text, text, text, uuid, int, int) from public, anon;
revoke execute on function public.get_my_ai_call_detail(uuid) from public, anon;
revoke execute on function public.get_my_active_ai_calls() from public, anon;

grant execute on function public.list_my_ai_calls(text, text, text, text, uuid, int, int) to authenticated;
grant execute on function public.get_my_ai_call_detail(uuid) to authenticated;
grant execute on function public.get_my_active_ai_calls() to authenticated;

-- ---------- 6. service_role-only Edge Function lifecycle RPCs --------

create or replace function public.service_create_ai_call_log(
  p_user_id uuid,
  p_tree_id uuid,
  p_feature text,
  p_parent_job_id uuid default null,
  p_target_person_id text default null,
  p_target_label text default '',
  p_provider text default 'anthropic',
  p_model text default '',
  p_key_hint text default null,
  p_tools_used text[] default '{}'::text[],
  p_status text default 'in_progress',
  p_stage_label text default '',
  p_attempt_number int default 1,
  p_max_attempts int default 1,
  p_input_summary jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  resolved_hint text := p_key_hint;
  new_id uuid;
begin
  if resolved_hint is null then
    select k.key_hint into resolved_hint
      from public.user_api_keys k
     where k.user_id = p_user_id
       and k.provider = p_provider
     limit 1;
  end if;

  insert into public.ai_call_logs (
    user_id,
    tree_id,
    feature,
    parent_job_id,
    target_person_id,
    target_label,
    provider,
    model,
    key_hint,
    tools_used,
    status,
    stage_label,
    attempt_number,
    max_attempts,
    input_summary,
    started_at
  )
  values (
    p_user_id,
    p_tree_id,
    p_feature,
    p_parent_job_id,
    nullif(btrim(coalesce(p_target_person_id, '')), ''),
    left(coalesce(p_target_label, ''), 240),
    p_provider,
    left(coalesce(p_model, ''), 120),
    left(resolved_hint, 64),
    coalesce(p_tools_used, '{}'::text[]),
    coalesce(p_status, 'in_progress'),
    left(coalesce(p_stage_label, ''), 240),
    greatest(1, coalesce(p_attempt_number, 1)),
    greatest(1, coalesce(p_max_attempts, 1)),
    public.sanitize_ai_call_input_summary(p_input_summary),
    now()
  )
  returning id into new_id;

  return new_id;
end $$;

create or replace function public.service_update_ai_call_log(
  p_call_id uuid,
  p_status text default null,
  p_stage_label text default null,
  p_attempt_number int default null,
  p_http_status int default null,
  p_input_tokens bigint default null,
  p_output_tokens bigint default null,
  p_estimated_spend_usd numeric default null,
  p_proposals_count int default null,
  p_outcome_summary text default null,
  p_error_code text default null,
  p_error_message text default null,
  p_completed boolean default false
) returns void
language plpgsql security definer set search_path = public as $$
declare
  done_at timestamptz := case when p_completed then now() else null end;
begin
  update public.ai_call_logs
     set status = coalesce(p_status, status),
         stage_label = coalesce(left(p_stage_label, 240), stage_label),
         attempt_number = coalesce(greatest(1, p_attempt_number), attempt_number),
         http_status = coalesce(p_http_status, http_status),
         input_tokens = coalesce(greatest(0, p_input_tokens), input_tokens),
         output_tokens = coalesce(greatest(0, p_output_tokens), output_tokens),
         estimated_spend_usd = coalesce(greatest(0, p_estimated_spend_usd), estimated_spend_usd),
         proposals_count = coalesce(greatest(0, p_proposals_count), proposals_count),
         outcome_summary = coalesce(left(p_outcome_summary, 500), outcome_summary),
         error_code = coalesce(left(p_error_code, 80), error_code),
         error_message = coalesce(left(p_error_message, 500), error_message),
         completed_at = case when p_completed then coalesce(completed_at, done_at) else completed_at end,
         duration_ms = case
           when p_completed then greatest(0, floor(extract(epoch from (coalesce(completed_at, done_at) - started_at)) * 1000)::int)
           else duration_ms
         end,
         updated_at = now()
   where id = p_call_id;
end $$;

revoke execute on function public.service_create_ai_call_log(
  uuid, uuid, text, uuid, text, text, text, text, text, text[], text, text, int, int, jsonb
) from public, anon, authenticated;

revoke execute on function public.service_update_ai_call_log(
  uuid, text, text, int, int, bigint, bigint, numeric, int, text, text, text, boolean
) from public, anon, authenticated;

grant execute on function public.service_create_ai_call_log(
  uuid, uuid, text, uuid, text, text, text, text, text, text[], text, text, int, int, jsonb
) to service_role;

grant execute on function public.service_update_ai_call_log(
  uuid, text, text, int, int, bigint, bigint, numeric, int, text, text, text, boolean
) to service_role;

-- ---------- 7. Propagate research-run stop to active ai_call_logs ----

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
         completed_at = now(),
         activity_log = activity_log || jsonb_build_array(
           jsonb_build_object('at', now(), 'message', 'Stopped by user')
         )
   where id = p_run_id
     and (created_by = uid or public.is_tree_owner(tree_id))
     and status in ('queued', 'running')
  returning * into row_out;

  if not found then
    raise exception 'Active research run not found or permission denied';
  end if;

  -- Mark any in-flight call log entries for this run as cancelled immediately
  update public.ai_call_logs
     set status = 'cancelled',
         stage_label = 'Cancelled by user',
         outcome_summary = 'Stopped at your request before the provider returned a response.',
         completed_at = now(),
         duration_ms = greatest(0, floor(extract(epoch from (now() - started_at)) * 1000)::int),
         updated_at = now()
   where parent_job_id = p_run_id
     and status in ('queued', 'in_progress', 'retrying');

  return row_out;
end $$;
