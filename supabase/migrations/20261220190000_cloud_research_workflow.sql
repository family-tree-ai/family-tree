-- =====================================================================
-- Issue #26: Cloud AI Research Engine (Claude & OpenAI), Job Queue
-- & Private Proposals-to-Suggestions Workflow.
--
-- Security & Privacy guarantees:
--   - Any signed-in tree member (viewer, editor, or owner) can start a
--     research run using their OWN Vault-encrypted personal API key.
--   - `research_proposals` remain strictly private to `created_by` until
--     explicitly submitted as a standard tree `suggestion`.
--   - Every run links to the active `ai_prompt_templates` version.
-- =====================================================================

-- ---------- 0. Harden tree permission helpers against SQL NULL --------
-- `null in (...)` evaluates to NULL in SQL; coalesce to FALSE so PL/pgSQL
-- `if not public.can_read_tree(...)` guards always trigger reliably.

create or replace function public.can_read_tree(p_tree_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.tree_role(p_tree_id) in ('viewer', 'editor', 'owner'), false)
$$;

create or replace function public.can_edit_tree(p_tree_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.tree_role(p_tree_id) in ('editor', 'owner'), false)
$$;

create or replace function public.is_tree_owner(p_tree_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(public.tree_role(p_tree_id) = 'owner', false)
$$;

-- ---------- 1. Extend research_runs for scope, progress & logs --------

alter table public.research_runs
  add column if not exists scope text not null default 'person' check (scope in ('person', 'branch', 'tree')),
  add column if not exists progress_pct int not null default 0 check (progress_pct >= 0 and progress_pct <= 100),
  add column if not exists activity_log jsonb not null default '[]'::jsonb,
  add column if not exists estimated_spend_usd numeric(10,4) not null default 0 check (estimated_spend_usd >= 0);

-- Allow any member of a tree (viewer/editor/owner) to create their own research runs & private proposals.
drop policy if exists "editors create research_runs" on public.research_runs;
create policy "members create research_runs" on public.research_runs
  for insert to authenticated
  with check (created_by = (select auth.uid()) and public.can_read_tree(tree_id));

drop policy if exists "users manage own research_proposals" on public.research_proposals;
create policy "users manage own research_proposals" on public.research_proposals
  for all to authenticated
  using (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
  with check (created_by = (select auth.uid()) and public.can_read_tree(tree_id));

-- ---------- 2. Research job queue & proposal conversion RPCs ----------

create or replace function public.start_research_run(
  p_tree_id uuid,
  p_scope text,
  p_person_id text default null,
  p_provider text default 'anthropic'
) returns public.research_runs
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  prompt_id uuid;
  row_out public.research_runs;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.can_read_tree(p_tree_id) then
    raise exception 'Not a member of this tree';
  end if;
  if p_scope not in ('person', 'branch', 'tree') then
    raise exception 'Invalid research scope: %', p_scope;
  end if;
  if p_provider not in ('anthropic', 'openai', 'gemini') then
    raise exception 'Unsupported provider: %', p_provider;
  end if;

  -- Require caller to have an active personal API key stored in Vault for this provider
  if not exists (
    select 1 from public.user_api_keys k
    where k.user_id = uid and k.provider = p_provider and k.is_active = true and k.vault_secret_id is not null
  ) then
    raise exception 'No connected % API key found in Settings -> AI keys', p_provider;
  end if;

  -- Resolve active planner prompt version (provider override first, fallback to default)
  select id into prompt_id
    from public.ai_prompt_templates
   where stage = 'planner'
     and is_active = true
     and provider in (p_provider, 'default')
   order by case when provider = p_provider then 0 else 1 end
   limit 1;

  insert into public.research_runs (
    tree_id, created_by, person_id, provider, scope, status,
    prompt_version_id, progress_pct, activity_log
  )
  values (
    p_tree_id,
    uid,
    nullif(btrim(coalesce(p_person_id, '')), ''),
    p_provider,
    p_scope,
    'queued',
    prompt_id,
    5,
    jsonb_build_array(
      jsonb_build_object('at', now(), 'message', 'Research run queued for ' || p_provider || ' (' || p_scope || ')')
    )
  )
  returning * into row_out;

  update public.user_api_keys
     set run_count = run_count + 1,
         updated_at = now()
   where user_id = uid and provider = p_provider;

  return row_out;
end $$;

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

  return row_out;
end $$;

-- Convert a private draft research_proposal into a standard tree suggestion.
create or replace function public.submit_research_proposal_as_suggestion(
  p_proposal_id uuid,
  p_summary text default null,
  p_change jsonb default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  prop public.research_proposals;
  sug_id uuid;
  final_summary text;
  final_change jsonb;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select * into prop
    from public.research_proposals
   where id = p_proposal_id and created_by = uid
   for update;

  if not found then
    raise exception 'Proposal not found or permission denied';
  end if;
  if prop.status <> 'draft' then
    raise exception 'Proposal has already been %', prop.status;
  end if;
  if not public.can_read_tree(prop.tree_id) then
    raise exception 'Not a member of this tree';
  end if;

  final_summary := coalesce(
    nullif(btrim(coalesce(p_summary, '')), ''),
    prop.proposal ->> 'summary',
    'AI research proposal'
  );
  final_change := coalesce(p_change, prop.proposal -> 'change', jsonb_build_object('people', '{}'::jsonb, 'unions', '{}'::jsonb));

  insert into public.suggestions (tree_id, created_by, summary, change, status)
  values (prop.tree_id, uid, final_summary, final_change, 'pending')
  returning id into sug_id;

  update public.research_proposals
     set status = 'submitted',
         suggestion_id = sug_id,
         updated_at = now()
   where id = prop.id;

  return jsonb_build_object(
    'proposal_id', prop.id,
    'suggestion_id', sug_id,
    'tree_id', prop.tree_id
  );
end $$;

create or replace function public.dismiss_research_proposal(p_proposal_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  update public.research_proposals
     set status = 'dismissed',
         updated_at = now()
   where id = p_proposal_id and created_by = uid;

  if not found then
    raise exception 'Proposal not found or permission denied';
  end if;
end $$;

revoke execute on function public.start_research_run(uuid, text, text, text) from public, anon;
revoke execute on function public.stop_research_run(uuid) from public, anon;
revoke execute on function public.submit_research_proposal_as_suggestion(uuid, text, jsonb) from public, anon;
revoke execute on function public.dismiss_research_proposal(uuid) from public, anon;

grant execute on function public.start_research_run(uuid, text, text, text) to authenticated;
grant execute on function public.stop_research_run(uuid) to authenticated;
grant execute on function public.submit_research_proposal_as_suggestion(uuid, text, jsonb) to authenticated;
grant execute on function public.dismiss_research_proposal(uuid) to authenticated;
