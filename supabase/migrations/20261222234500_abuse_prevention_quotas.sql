-- =====================================================================
-- Issue #36: Abuse Prevention, Rate Limiting & Per-Tree/User Quotas
--
-- Adds:
--   1. System-Admin configurable `public.platform_quotas` table
--   2. Internal `public.rate_limit_events` sliding-window table + RPC
--   3. Server-side upload quota & MIME validation (`check_tree_upload_quota`)
--   4. Server-side GEDCOM people count & creation rate limit in `create_my_tree`
--   5. Server-side concurrent run & trigger rate limit in `start_research_run`
--   6. Server-side invite creation rate limit trigger on `public.tree_invites`
-- =====================================================================

-- ---------- 1. Configurable Platform Quotas ---------------------------

create table if not exists public.platform_quotas (
  id int primary key default 1 check (id = 1),
  max_upload_file_bytes bigint not null default 20971520 check (max_upload_file_bytes >= 1048576 and max_upload_file_bytes <= 104857600),
  allowed_mime_types text[] not null default array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf'],
  default_tree_storage_quota_mb int not null default 250 check (default_tree_storage_quota_mb >= 10),
  max_tree_storage_objects int not null default 500 check (max_tree_storage_objects >= 10),
  max_gedcom_people int not null default 2500 check (max_gedcom_people >= 50),
  max_concurrent_research_runs int not null default 2 check (max_concurrent_research_runs >= 1 and max_concurrent_research_runs <= 20),
  rate_limit_invites_per_hour int not null default 20 check (rate_limit_invites_per_hour >= 1),
  rate_limit_gedcom_imports_per_hour int not null default 5 check (rate_limit_gedcom_imports_per_hour >= 1),
  rate_limit_uploads_per_hour int not null default 60 check (rate_limit_uploads_per_hour >= 1),
  rate_limit_research_runs_per_hour int not null default 10 check (rate_limit_research_runs_per_hour >= 1),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

insert into public.platform_quotas (id) values (1) on conflict (id) do nothing;

alter table public.platform_quotas enable row level security;

revoke all on public.platform_quotas from public, anon;
grant select on public.platform_quotas to authenticated;

drop policy if exists "authenticated read platform_quotas" on public.platform_quotas;
create policy "authenticated read platform_quotas" on public.platform_quotas
  for select to authenticated
  using (true);

create or replace function public.system_admin_update_quotas(
  p_max_upload_file_bytes bigint default null,
  p_allowed_mime_types text[] default null,
  p_default_tree_storage_quota_mb int default null,
  p_max_tree_storage_objects int default null,
  p_max_gedcom_people int default null,
  p_max_concurrent_research_runs int default null,
  p_rate_limit_invites_per_hour int default null,
  p_rate_limit_gedcom_imports_per_hour int default null,
  p_rate_limit_uploads_per_hour int default null,
  p_rate_limit_research_runs_per_hour int default null,
  p_reason text default 'Updated platform quotas'
) returns public.platform_quotas
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  row_out public.platform_quotas;
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;

  update public.platform_quotas
     set max_upload_file_bytes = coalesce(p_max_upload_file_bytes, max_upload_file_bytes),
         allowed_mime_types = coalesce(p_allowed_mime_types, allowed_mime_types),
         default_tree_storage_quota_mb = coalesce(p_default_tree_storage_quota_mb, default_tree_storage_quota_mb),
         max_tree_storage_objects = coalesce(p_max_tree_storage_objects, max_tree_storage_objects),
         max_gedcom_people = coalesce(p_max_gedcom_people, max_gedcom_people),
         max_concurrent_research_runs = coalesce(p_max_concurrent_research_runs, max_concurrent_research_runs),
         rate_limit_invites_per_hour = coalesce(p_rate_limit_invites_per_hour, rate_limit_invites_per_hour),
         rate_limit_gedcom_imports_per_hour = coalesce(p_rate_limit_gedcom_imports_per_hour, rate_limit_gedcom_imports_per_hour),
         rate_limit_uploads_per_hour = coalesce(p_rate_limit_uploads_per_hour, rate_limit_uploads_per_hour),
         rate_limit_research_runs_per_hour = coalesce(p_rate_limit_research_runs_per_hour, rate_limit_research_runs_per_hour),
         updated_at = now(),
         updated_by = uid
   where id = 1
  returning * into row_out;

  perform public.record_audit_event(
    'moderation.platform_quotas_updated',
    'info',
    null,
    'platform_quotas',
    jsonb_build_object('reason', btrim(coalesce(p_reason, '')))
  );

  return row_out;
end $$;

-- ---------- 2. Sliding-Window Rate Limiting Table & Helper ------------

create table if not exists public.rate_limit_events (
  id bigserial primary key,
  actor_key text not null,
  action text not null,
  created_at timestamptz not null default now()
);

create index if not exists idx_rate_limit_events_lookup
  on public.rate_limit_events (actor_key, action, created_at desc);

alter table public.rate_limit_events enable row level security;
revoke all on public.rate_limit_events from public, anon, authenticated;

create or replace function public.check_rate_limit(
  p_actor_key text,
  p_action text,
  p_max_count int,
  p_window_seconds int default 3600
) returns void
language plpgsql security definer set search_path = public as $$
declare
  recent_count int := 0;
  win_secs int := greatest(10, coalesce(p_window_seconds, 3600));
begin
  -- Opportunistic cleanup of events older than 24 hours
  delete from public.rate_limit_events
   where actor_key = p_actor_key
     and action = p_action
     and created_at < now() - interval '24 hours';

  select count(*) into recent_count
    from public.rate_limit_events
   where actor_key = p_actor_key
     and action = p_action
     and created_at >= now() - make_interval(secs => win_secs);

  if recent_count >= greatest(1, p_max_count) then
    raise exception 'RATE_LIMIT_EXCEEDED: Too many % requests. Please wait before trying again.', p_action;
  end if;

  insert into public.rate_limit_events (actor_key, action)
  values (p_actor_key, p_action);
end $$;

-- ---------- 3. Server-Side Storage & Upload Quota Check ---------------

create or replace function public.check_tree_upload_quota(
  p_tree_id uuid,
  p_file_bytes bigint,
  p_mime_type text
) returns jsonb
language plpgsql security definer set search_path = public, storage as $$
declare
  uid uuid := (select auth.uid());
  q public.platform_quotas;
  tree_quota_mb int;
  used_objects int := 0;
  used_bytes bigint := 0;
  max_tree_bytes bigint;
  clean_mime text := lower(btrim(coalesce(p_mime_type, '')));
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.can_edit_tree(p_tree_id) then
    raise exception 'Not permitted to upload files to this tree';
  end if;

  select * into q from public.platform_quotas where id = 1;

  if p_file_bytes is null or p_file_bytes <= 0 or p_file_bytes > q.max_upload_file_bytes then
    raise exception 'QUOTA_FILE_TOO_LARGE: File exceeds maximum allowed upload size (% bytes)', q.max_upload_file_bytes;
  end if;

  if clean_mime = '' or not (clean_mime = any(q.allowed_mime_types)) then
    raise exception 'QUOTA_MIME_NOT_ALLOWED: File type % is not allowed', clean_mime;
  end if;

  perform public.check_rate_limit('user:' || uid::text, 'upload', q.rate_limit_uploads_per_hour, 3600);

  select coalesce(t.storage_quota_mb, q.default_tree_storage_quota_mb)
    into tree_quota_mb
    from public.trees t
   where t.id = p_tree_id;

  max_tree_bytes := coalesce(tree_quota_mb, q.default_tree_storage_quota_mb)::bigint * 1024 * 1024;

  select count(*)::int, coalesce(sum(coalesce((metadata ->> 'size')::bigint, 0)), 0)
    into used_objects, used_bytes
    from storage.objects
   where bucket_id = 'photos'
     and name like 'trees/' || p_tree_id::text || '/%';

  if used_objects >= q.max_tree_storage_objects then
    raise exception 'QUOTA_OBJECT_COUNT_LIMIT: Tree has reached its maximum file count (%)', q.max_tree_storage_objects;
  end if;

  if used_bytes + p_file_bytes > max_tree_bytes then
    raise exception 'QUOTA_STORAGE_LIMIT: Tree storage quota (% MB) exceeded', coalesce(tree_quota_mb, q.default_tree_storage_quota_mb);
  end if;

  return jsonb_build_object(
    'allowed', true,
    'used_objects', used_objects,
    'max_objects', q.max_tree_storage_objects,
    'used_bytes', used_bytes,
    'max_bytes', max_tree_bytes
  );
end $$;

-- ---------- 4. Enforce Quotas & Rate Limits on Invite Creation --------

create or replace function public.enforce_invite_rate_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := coalesce(new.created_by, (select auth.uid()));
  max_per_hour int;
begin
  if uid is not null then
    select rate_limit_invites_per_hour into max_per_hour from public.platform_quotas where id = 1;
    perform public.check_rate_limit('user:' || uid::text, 'create_invite', coalesce(max_per_hour, 20), 3600);
  end if;
  return new;
end $$;

drop trigger if exists trg_enforce_invite_rate_limit on public.tree_invites;
create trigger trg_enforce_invite_rate_limit
  before insert on public.tree_invites
  for each row execute function public.enforce_invite_rate_limit();

-- ---------- 5. Enforce GEDCOM & Rate Limits in create_my_tree ---------

create or replace function public.create_my_tree(
  p_name text,
  p_people jsonb default '[]'::jsonb,
  p_unions jsonb default '[]'::jsonb,
  p_home_person_id text default null,
  p_visibility text default 'public'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  q public.platform_quotas;
  clean_name text := btrim(coalesce(p_name, ''));
  clean_vis text := case when p_visibility in ('public', 'private') then p_visibility else 'public' end;
  is_suspended boolean := false;
  incoming_people int := 0;
  new_tree_id uuid;
  p_item jsonb;
  u_item jsonb;
  p_count int := 0;
  u_count int := 0;
  pid text;
  uid_text text;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select (suspended_at is not null) into is_suspended
    from public.profiles
   where user_id = uid;
  if coalesce(is_suspended, false) then
    raise exception 'Account is suspended';
  end if;

  if length(clean_name) < 1 or length(clean_name) > 120 then
    raise exception 'Tree name must be between 1 and 120 characters';
  end if;

  select * into q from public.platform_quotas where id = 1;

  if jsonb_typeof(p_people) = 'array' then
    incoming_people := jsonb_array_length(p_people);
    if incoming_people > q.max_gedcom_people then
      raise exception 'QUOTA_GEDCOM_TOO_LARGE: Import exceeds maximum allowed % people', q.max_gedcom_people;
    end if;
  end if;

  perform public.check_rate_limit('user:' || uid::text, 'create_tree', q.rate_limit_gedcom_imports_per_hour, 3600);

  insert into public.trees (name, visibility, owner_id, home_person_id)
  values (clean_name, clean_vis, uid, nullif(btrim(coalesce(p_home_person_id, '')), ''))
  returning id into new_tree_id;

  insert into public.tree_members (tree_id, user_id, role, person_id)
  values (new_tree_id, uid, 'owner', nullif(btrim(coalesce(p_home_person_id, '')), ''));

  if jsonb_typeof(p_people) = 'array' then
    for p_item in select value from jsonb_array_elements(p_people) loop
      pid := nullif(btrim(coalesce(p_item ->> 'id', '')), '');
      if pid is not null then
        insert into public.people (id, tree_id, data)
        values (pid, new_tree_id, p_item)
        on conflict (id) do nothing;
        p_count := p_count + 1;
      end if;
    end loop;
  end if;

  if jsonb_typeof(p_unions) = 'array' then
    for u_item in select value from jsonb_array_elements(p_unions) loop
      uid_text := nullif(btrim(coalesce(u_item ->> 'id', '')), '');
      if uid_text is not null then
        insert into public.unions (id, tree_id, data)
        values (uid_text, new_tree_id, u_item)
        on conflict (id) do nothing;
        u_count := u_count + 1;
      end if;
    end loop;
  end if;

  update public.profiles
     set registered_at = coalesce(registered_at, now())
   where user_id = uid;

  perform public.record_audit_event(
    'tree.self_service_created',
    'info',
    new_tree_id,
    new_tree_id::text,
    jsonb_build_object('visibility', clean_vis, 'people_count', p_count, 'unions_count', u_count)
  );

  return jsonb_build_object(
    'tree_id', new_tree_id,
    'name', clean_name,
    'visibility', clean_vis,
    'people_count', p_count,
    'unions_count', u_count
  );
end $$;

-- ---------- 6. Enforce Concurrent Run & Rate Limits in start_research_run

create or replace function public.start_research_run(
  p_tree_id uuid,
  p_scope text,
  p_person_id text default null,
  p_provider text default 'anthropic'
) returns public.research_runs
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  q public.platform_quotas;
  active_runs int := 0;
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

  select * into q from public.platform_quotas where id = 1;

  select count(*)::int into active_runs
    from public.research_runs
   where created_by = uid
     and status in ('queued', 'running');

  if active_runs >= q.max_concurrent_research_runs then
    raise exception 'QUOTA_CONCURRENT_RESEARCH: Maximum concurrent AI research runs (%) reached', q.max_concurrent_research_runs;
  end if;

  perform public.check_rate_limit('user:' || uid::text, 'research_run', q.rate_limit_research_runs_per_hour, 3600);

  if not exists (
    select 1 from public.user_api_keys k
    where k.user_id = uid and k.provider = p_provider and k.is_active = true and k.vault_secret_id is not null
  ) then
    raise exception 'No connected % API key found in Settings -> AI keys', p_provider;
  end if;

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

-- ---------- 7. Permissions --------------------------------------------

revoke execute on function public.check_rate_limit(text, text, int, int) from public, anon, authenticated;
grant execute on function public.check_rate_limit(text, text, int, int) to service_role;

revoke execute on function public.check_tree_upload_quota(uuid, bigint, text) from public, anon;
grant execute on function public.check_tree_upload_quota(uuid, bigint, text) to authenticated;

revoke execute on function public.system_admin_update_quotas(bigint, text[], int, int, int, int, int, int, int, int, text) from public, anon;
grant execute on function public.system_admin_update_quotas(bigint, text[], int, int, int, int, int, int, int, int, text) to authenticated;
