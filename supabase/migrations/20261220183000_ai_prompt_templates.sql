-- =====================================================================
-- Issue #34: System Admin — Versioned AI Research Prompt Templates
--
-- Stores editable, version-controlled AI research prompts per stage and
-- provider override, enforces mandatory living-people privacy guardrails
-- and required template placeholders server-side, links research_runs to
-- prompt_version_id, and logs every edit/activation/rollback to audit_logs.
-- =====================================================================

-- ---------- 1. ai_prompt_templates table & research_runs link ---------

create table if not exists public.ai_prompt_templates (
  id uuid primary key default gen_random_uuid(),
  stage text not null check (stage in ('planner', 'extractor', 'verifier', 'connection_verifier')),
  provider text not null default 'default' check (provider in ('default', 'anthropic', 'openai', 'gemini')),
  version int not null check (version >= 1),
  body text not null,
  required_vars text[] not null default '{}',
  changelog text,
  is_active boolean not null default false,
  updated_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  unique (stage, provider, version)
);

create unique index if not exists idx_ai_prompt_active
  on public.ai_prompt_templates (stage, provider)
  where is_active = true;

create index if not exists idx_ai_prompt_stage_provider
  on public.ai_prompt_templates (stage, provider, version desc);

alter table public.research_runs
  add column if not exists prompt_version_id uuid references public.ai_prompt_templates (id) on delete set null;

create index if not exists idx_research_runs_prompt_version
  on public.research_runs (prompt_version_id);

grant select, insert, update on public.ai_prompt_templates to authenticated;
revoke all on public.ai_prompt_templates from anon;

alter table public.ai_prompt_templates enable row level security;

drop policy if exists "system admins manage ai_prompt_templates" on public.ai_prompt_templates;
create policy "system admins manage ai_prompt_templates" on public.ai_prompt_templates
  for all to authenticated
  using (public.is_system_admin())
  with check (public.is_system_admin());

-- ---------- 2. Seed built-in v1 default templates ---------------------

insert into public.ai_prompt_templates (stage, provider, version, body, required_vars, changelog, is_active) values
  (
    'planner',
    'default',
    1,
    'You are a careful genealogical research planner investigating {{person_name}} (born {{birth_date}}, {{birth_place}}). Propose targeted historical archive queries for deceased ancestors only. PRIVACY RULE: Never search for or store private details, addresses, phone numbers, social media profiles, or photos of living individuals.',
    array['person_name', 'birth_date', 'birth_place'],
    'Initial built-in v1 planner prompt',
    true
  ),
  (
    'extractor',
    'default',
    1,
    'Extract structured genealogical facts about {{person_name}} from the provided historical source text: {{source_text}}. Cite exact quotes and dates. PRIVACY RULE: Strip any private contact details or sensitive information about living individuals.',
    array['person_name', 'source_text'],
    'Initial built-in v1 extractor prompt',
    true
  ),
  (
    'verifier',
    'default',
    1,
    'Cross-check candidate research proposals for {{person_name}} against existing tree facts: {{proposals_json}}. Score evidence reliability and flag conflicts. PRIVACY RULE: Reject any proposal containing private details of living individuals.',
    array['person_name', 'proposals_json'],
    'Initial built-in v1 cross-model verifier prompt',
    true
  ),
  (
    'connection_verifier',
    'default',
    1,
    'Compare two deceased ancestor records across separate trees: {{source_person}} and {{target_person}}. Assess whether they represent the same historical individual. PRIVACY RULE: Only deceased individuals may be matched; immediately reject if either person may be living.',
    array['source_person', 'target_person'],
    'Initial built-in v1 cross-tree connection verifier prompt',
    true
  )
on conflict (stage, provider, version) do nothing;

-- ---------- 3. System Admin prompt management RPCs --------------------

create or replace function public.system_admin_list_prompts(p_stage text default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  return coalesce((
    select jsonb_agg(row_to_json(t))
    from (
      select id, stage, provider, version, body, required_vars, changelog, is_active, updated_by, created_at
      from public.ai_prompt_templates
      where (p_stage is null or p_stage = '' or stage = p_stage)
      order by stage asc, provider asc, version desc
    ) t
  ), '[]'::jsonb);
end $$;

create or replace function public.system_admin_save_prompt(
  p_stage text,
  p_provider text,
  p_body text,
  p_changelog text default null,
  p_activate boolean default true
) returns public.ai_prompt_templates
language plpgsql security definer set search_path = public as $$
declare
  clean_body text := btrim(coalesce(p_body, ''));
  req_vars text[];
  v text;
  next_ver int;
  row_out public.ai_prompt_templates;
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if p_stage not in ('planner', 'extractor', 'verifier', 'connection_verifier') then
    raise exception 'Invalid prompt stage: %', p_stage;
  end if;
  if p_provider not in ('default', 'anthropic', 'openai', 'gemini') then
    raise exception 'Invalid prompt provider: %', p_provider;
  end if;
  if length(clean_body) < 30 then
    raise exception 'Prompt body is too short';
  end if;
  if lower(clean_body) not like '%living%' then
    raise exception 'Prompt must include mandatory living-people privacy instructions';
  end if;

  req_vars := case p_stage
    when 'planner' then array['person_name', 'birth_date', 'birth_place']
    when 'extractor' then array['person_name', 'source_text']
    when 'verifier' then array['person_name', 'proposals_json']
    else array['source_person', 'target_person']
  end;

  foreach v in array req_vars loop
    if position('{{' || v || '}}' in clean_body) = 0 then
      raise exception 'Missing required placeholder: {{%}}', v;
    end if;
  end loop;

  select coalesce(max(version), 0) + 1 into next_ver
    from public.ai_prompt_templates
   where stage = p_stage and provider = p_provider;

  if coalesce(p_activate, true) then
    update public.ai_prompt_templates
       set is_active = false
     where stage = p_stage and provider = p_provider and is_active = true;
  end if;

  insert into public.ai_prompt_templates (stage, provider, version, body, required_vars, changelog, is_active, updated_by)
  values (p_stage, p_provider, next_ver, clean_body, req_vars, nullif(btrim(coalesce(p_changelog, '')), ''), coalesce(p_activate, true), (select auth.uid()))
  returning * into row_out;

  perform public.record_audit_event(
    case when row_out.is_active then 'prompt.created_and_activated' else 'prompt.created' end,
    'info',
    null,
    row_out.id::text,
    jsonb_build_object('stage', p_stage, 'provider', p_provider, 'version', next_ver, 'changelog', row_out.changelog)
  );

  return row_out;
end $$;

create or replace function public.system_admin_activate_prompt(p_prompt_id uuid) returns public.ai_prompt_templates
language plpgsql security definer set search_path = public as $$
declare
  target public.ai_prompt_templates;
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  select * into target from public.ai_prompt_templates where id = p_prompt_id;
  if not found then
    raise exception 'Prompt version not found';
  end if;

  update public.ai_prompt_templates
     set is_active = false
   where stage = target.stage and provider = target.provider and is_active = true and id <> target.id;

  update public.ai_prompt_templates
     set is_active = true
   where id = target.id
  returning * into target;

  perform public.record_audit_event(
    'prompt.activated',
    'info',
    null,
    target.id::text,
    jsonb_build_object('stage', target.stage, 'provider', target.provider, 'version', target.version)
  );

  return target;
end $$;

revoke execute on function public.system_admin_list_prompts(text) from public, anon;
revoke execute on function public.system_admin_save_prompt(text, text, text, text, boolean) from public, anon;
revoke execute on function public.system_admin_activate_prompt(uuid) from public, anon;

grant execute on function public.system_admin_list_prompts(text) to authenticated;
grant execute on function public.system_admin_save_prompt(text, text, text, text, boolean) to authenticated;
grant execute on function public.system_admin_activate_prompt(uuid) to authenticated;
