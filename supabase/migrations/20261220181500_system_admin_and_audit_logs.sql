-- =====================================================================
-- Issue #33: Platform-level System Admin role, Global Overview Metrics,
-- and Privacy-Preserving Activity / Operational Audit Logs.
--
-- Security guarantees:
--   - `system_admins` is completely separate from per-tree roles
--     (`owner` / `editor` / `viewer`).
--   - `audit_logs` stores ONLY operational metadata, IDs, and event types
--     (never living-person private details) and is readable ONLY by
--     designated `system_admins`.
-- =====================================================================

-- ---------- 1. Platform-level system_admins table ---------------------

create table if not exists public.system_admins (
  user_id uuid primary key references auth.users on delete cascade,
  granted_by uuid references auth.users on delete set null,
  granted_at timestamptz not null default now(),
  note text
);

create or replace function public.is_system_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.system_admins sa
    where sa.user_id = (select auth.uid())
  )
$$;

grant select on public.system_admins to authenticated;
revoke all on public.system_admins from anon;

alter table public.system_admins enable row level security;

drop policy if exists "read own or system_admin" on public.system_admins;
create policy "read own or system_admin" on public.system_admins
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_system_admin());

-- ---------- 2. Privacy-preserving audit_logs table --------------------

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  severity text not null default 'info' check (severity in ('info', 'warn', 'error')),
  actor_user_id uuid references auth.users on delete set null,
  tree_id uuid references public.trees on delete set null,
  target_id text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_audit_logs_created_at on public.audit_logs (created_at desc);
create index if not exists idx_audit_logs_event_created on public.audit_logs (event_type, created_at desc);
create index if not exists idx_audit_logs_severity_created on public.audit_logs (severity, created_at desc);
create index if not exists idx_audit_logs_tree_created on public.audit_logs (tree_id, created_at desc);

grant select on public.audit_logs to authenticated;
revoke all on public.audit_logs from anon;

alter table public.audit_logs enable row level security;

drop policy if exists "system admins read audit_logs" on public.audit_logs;
create policy "system admins read audit_logs" on public.audit_logs
  for select to authenticated
  using (public.is_system_admin());

-- Internal helper to append privacy-preserving audit events.
create or replace function public.record_audit_event(
  p_event_type text,
  p_severity text default 'info',
  p_tree_id uuid default null,
  p_target_id text default null,
  p_metadata jsonb default '{}'::jsonb
) returns void
language sql security definer set search_path = public as $$
  insert into public.audit_logs (event_type, severity, actor_user_id, tree_id, target_id, metadata)
  values (
    p_event_type,
    case when p_severity in ('info', 'warn', 'error') then p_severity else 'info' end,
    (select auth.uid()),
    p_tree_id,
    p_target_id,
    coalesce(p_metadata, '{}'::jsonb)
  )
$$;

-- ---------- 3. Operational audit triggers -----------------------------

create or replace function public.audit_tree_changes() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.record_audit_event('tree.created', 'info', new.id, new.id::text, jsonb_build_object('visibility', new.visibility));
    return new;
  elsif tg_op = 'UPDATE' and old.visibility is distinct from new.visibility then
    perform public.record_audit_event('tree.visibility_changed', 'info', new.id, new.id::text, jsonb_build_object('from', old.visibility, 'to', new.visibility));
    return new;
  elsif tg_op = 'DELETE' then
    perform public.record_audit_event('tree.deleted', 'warn', null, old.id::text, jsonb_build_object('visibility', old.visibility));
    return old;
  end if;
  return coalesce(new, old);
end $$;

drop trigger if exists audit_tree_changes on public.trees;
create trigger audit_tree_changes
  after insert or update or delete on public.trees
  for each row execute function public.audit_tree_changes();

create or replace function public.audit_invite_changes() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.record_audit_event('invite.created', 'info', new.tree_id, new.id::text, jsonb_build_object('role', new.role));
  elsif tg_op = 'UPDATE' and old.revoked_at is null and new.revoked_at is not null then
    perform public.record_audit_event('invite.revoked', 'info', new.tree_id, new.id::text, jsonb_build_object('uses_count', new.uses_count));
  end if;
  return new;
end $$;

drop trigger if exists audit_invite_changes on public.tree_invites;
create trigger audit_invite_changes
  after insert or update on public.tree_invites
  for each row execute function public.audit_invite_changes();

create or replace function public.audit_research_run_changes() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.record_audit_event('research.queued', 'info', new.tree_id, new.id::text, jsonb_build_object('provider', new.provider));
  elsif tg_op = 'UPDATE' and old.status is distinct from new.status then
    perform public.record_audit_event(
      'research.' || new.status,
      case when new.status = 'failed' then 'error' when new.status = 'cancelled' then 'warn' else 'info' end,
      new.tree_id,
      new.id::text,
      jsonb_build_object('provider', new.provider)
    );
  end if;
  return new;
end $$;

drop trigger if exists audit_research_run_changes on public.research_runs;
create trigger audit_research_run_changes
  after insert or update on public.research_runs
  for each row execute function public.audit_research_run_changes();

-- ---------- 4. System Admin Overview & Logs RPCs ----------------------

create or replace function public.system_admin_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  return jsonb_build_object(
    'trees_total', (select count(*)::int from public.trees),
    'trees_public', (select count(*)::int from public.trees where visibility = 'public'),
    'trees_private', (select count(*)::int from public.trees where visibility = 'private'),
    'users_total', (select count(*)::int from public.profiles),
    'users_last_7d', (select count(*)::int from public.profiles where created_at >= now() - interval '7 days'),
    'users_last_30d', (select count(*)::int from public.profiles where created_at >= now() - interval '30 days'),
    'research_runs_queued', (select count(*)::int from public.research_runs where status = 'queued'),
    'research_runs_running', (select count(*)::int from public.research_runs where status = 'running'),
    'research_runs_completed', (select count(*)::int from public.research_runs where status = 'completed'),
    'research_runs_failed', (select count(*)::int from public.research_runs where status = 'failed'),
    'research_runs_cancelled', (select count(*)::int from public.research_runs where status = 'cancelled'),
    'connections_suggested', (select count(*)::int from public.tree_connections where status = 'suggested'),
    'connections_linked', (select count(*)::int from public.tree_connections where status = 'linked'),
    'connections_rejected', (select count(*)::int from public.tree_connections where status = 'rejected'),
    'audit_logs_24h', (select count(*)::int from public.audit_logs where created_at >= now() - interval '24 hours'),
    'errors_24h', (select count(*)::int from public.audit_logs where severity = 'error' and created_at >= now() - interval '24 hours')
  );
end $$;

create or replace function public.system_admin_logs(
  p_event_type text default null,
  p_severity text default null,
  p_search text default null,
  p_limit int default 100
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  lim int := greatest(1, least(coalesce(p_limit, 100), 500));
  q text := nullif(btrim(coalesce(p_search, '')), '');
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  return coalesce((
    select jsonb_agg(row_to_json(t))
    from (
      select id, event_type, severity, actor_user_id, tree_id, target_id, metadata, created_at
      from public.audit_logs
      where (p_event_type is null or p_event_type = '' or event_type = p_event_type)
        and (p_severity is null or p_severity = '' or severity = p_severity)
        and (
          q is null
          or event_type ilike '%' || q || '%'
          or coalesce(target_id, '') ilike '%' || q || '%'
          or coalesce(tree_id::text, '') ilike '%' || q || '%'
          or metadata::text ilike '%' || q || '%'
        )
      order by created_at desc
      limit lim
    ) t
  ), '[]'::jsonb);
end $$;

revoke execute on function public.record_audit_event(text, text, uuid, text, jsonb) from public, anon, authenticated;
revoke execute on function public.is_system_admin() from public, anon;
revoke execute on function public.system_admin_overview() from public, anon;
revoke execute on function public.system_admin_logs(text, text, text, int) from public, anon;

grant execute on function public.is_system_admin() to authenticated;
grant execute on function public.system_admin_overview() to authenticated;
grant execute on function public.system_admin_logs(text, text, text, int) to authenticated;
