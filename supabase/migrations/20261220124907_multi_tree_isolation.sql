-- =====================================================================
-- Issue #22: Multi-tree database schema, tree_id isolation,
-- Storage scoping & Tree #1 zero-downtime migration.
--
-- Expand-and-contract friendly:
--   - Tree #1 has fixed UUID '00000000-0000-0000-0000-000000000001'.
--   - All tree_id columns default to Tree #1 so existing single-tree
--     queries and rollbacks continue working seamlessly.
--   - Existing profiles are migrated into tree_members and kept in sync
--     via trigger for Tree #1.
-- =====================================================================

-- ---------- 1. Multi-tree core tables ---------------------------------

create table if not exists public.trees (
  id uuid primary key default gen_random_uuid(),
  slug text unique,
  name text not null,
  description text,
  visibility text not null default 'private' check (visibility in ('private', 'public')),
  owner_id uuid references auth.users on delete set null,
  home_person_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_trees_owner_id on public.trees (owner_id);
create index if not exists idx_trees_visibility on public.trees (visibility) where visibility = 'public';

create table if not exists public.tree_members (
  tree_id uuid not null references public.trees (id) on delete cascade,
  user_id uuid not null references auth.users on delete cascade,
  role text not null default 'viewer' check (role in ('viewer', 'editor', 'owner')),
  person_id text,
  joined_at timestamptz not null default now(),
  primary key (tree_id, user_id)
);

create index if not exists idx_tree_members_user_id on public.tree_members (user_id);
create index if not exists idx_tree_members_tree_role on public.tree_members (tree_id, role);

create table if not exists public.tree_invites (
  id uuid primary key default gen_random_uuid(),
  tree_id uuid not null references public.trees (id) on delete cascade,
  code text not null unique,
  email text check (email is null or (email = lower(btrim(email)) and position('@' in email) > 1)),
  role text not null default 'viewer' check (role in ('viewer', 'editor', 'owner')),
  person_id text,
  max_uses int check (max_uses is null or max_uses > 0),
  uses_count int not null default 0 check (uses_count >= 0),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_tree_invites_tree_id on public.tree_invites (tree_id);

-- Personal BYOK AI keys (metadata only; plaintext secrets live in Supabase Vault).
create table if not exists public.user_api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai', 'gemini')),
  vault_secret_id uuid,
  key_hint text,
  is_active boolean not null default true,
  last_validated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);

create index if not exists idx_user_api_keys_user_id on public.user_api_keys (user_id);

-- Cloud AI research jobs & private proposals.
create table if not exists public.research_runs (
  id uuid primary key default gen_random_uuid(),
  tree_id uuid not null references public.trees (id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  person_id text,
  provider text not null check (provider in ('anthropic', 'openai', 'gemini')),
  model text,
  status text not null default 'queued' check (status in ('queued', 'running', 'completed', 'failed', 'cancelled')),
  prompt_version text,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_research_runs_tree_status on public.research_runs (tree_id, status, created_at desc);
create index if not exists idx_research_runs_created_by on public.research_runs (created_by);

create table if not exists public.research_proposals (
  id uuid primary key default gen_random_uuid(),
  run_id uuid references public.research_runs (id) on delete cascade,
  tree_id uuid not null references public.trees (id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users on delete cascade,
  person_id text,
  proposal jsonb not null,
  confidence_score int check (confidence_score is null or (confidence_score >= 0 and confidence_score <= 100)),
  status text not null default 'draft' check (status in ('draft', 'submitted', 'dismissed')),
  suggestion_id uuid references public.suggestions (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_research_proposals_tree_user on public.research_proposals (tree_id, created_by, status);
create index if not exists idx_research_proposals_run_id on public.research_proposals (run_id);

-- Mutual-consent cross-tree connection matches (deceased ancestors only in Phase 2).
create table if not exists public.tree_connections (
  id uuid primary key default gen_random_uuid(),
  source_tree_id uuid not null references public.trees (id) on delete cascade,
  target_tree_id uuid not null references public.trees (id) on delete cascade,
  source_person_id text not null,
  target_person_id text not null,
  match_score numeric(5,2) check (match_score is null or (match_score >= 0 and match_score <= 100)),
  match_details jsonb,
  status text not null default 'suggested' check (status in ('suggested', 'source_approved', 'target_approved', 'linked', 'rejected')),
  source_decided_by uuid references auth.users on delete set null,
  target_decided_by uuid references auth.users on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (source_tree_id <> target_tree_id),
  unique (source_tree_id, source_person_id, target_tree_id, target_person_id)
);

create index if not exists idx_tree_connections_source on public.tree_connections (source_tree_id, status);
create index if not exists idx_tree_connections_target on public.tree_connections (target_tree_id, status);

-- ---------- 2. Provision Tree #1 & backfill existing tables -----------

insert into public.trees (id, slug, name, visibility, owner_id, home_person_id)
values (
  '00000000-0000-0000-0000-000000000001'::uuid,
  'default',
  'Family Tree',
  'public',
  (select user_id from public.profiles where role = 'admin' order by created_at asc limit 1),
  (select person_id from public.profiles where role = 'admin' and person_id is not null order by created_at asc limit 1)
)
on conflict (id) do nothing;

-- Add tree_id (NOT NULL DEFAULT Tree #1) to existing domain tables.
alter table public.people
  add column if not exists tree_id uuid not null default '00000000-0000-0000-0000-000000000001'::uuid
  references public.trees (id) on delete cascade;

alter table public.unions
  add column if not exists tree_id uuid not null default '00000000-0000-0000-0000-000000000001'::uuid
  references public.trees (id) on delete cascade;

alter table public.suggestions
  add column if not exists tree_id uuid not null default '00000000-0000-0000-0000-000000000001'::uuid
  references public.trees (id) on delete cascade;

alter table public.findings
  add column if not exists tree_id uuid not null default '00000000-0000-0000-0000-000000000001'::uuid
  references public.trees (id) on delete cascade;

alter table public.finding_decisions
  add column if not exists tree_id uuid not null default '00000000-0000-0000-0000-000000000001'::uuid
  references public.trees (id) on delete cascade;

alter table public.pending_users
  add column if not exists tree_id uuid not null default '00000000-0000-0000-0000-000000000001'::uuid
  references public.trees (id) on delete cascade;

create index if not exists idx_people_tree_id on public.people (tree_id);
create index if not exists idx_unions_tree_id on public.unions (tree_id);
create index if not exists idx_suggestions_tree_created on public.suggestions (tree_id, created_at desc);
create index if not exists idx_findings_tree_id on public.findings (tree_id);
create index if not exists idx_finding_decisions_tree_id on public.finding_decisions (tree_id);
create index if not exists idx_pending_users_tree_id on public.pending_users (tree_id);

-- Migrate existing approved profiles into Tree #1 tree_members.
insert into public.tree_members (tree_id, user_id, role, person_id, joined_at)
select
  '00000000-0000-0000-0000-000000000001'::uuid,
  p.user_id,
  case p.role
    when 'admin' then 'owner'
    when 'member' then 'editor'
    else 'viewer'
  end,
  p.person_id,
  p.created_at
from public.profiles p
where p.role in ('viewer', 'member', 'admin')
on conflict (tree_id, user_id) do update
  set role = excluded.role,
      person_id = excluded.person_id;

-- Keep Tree #1 tree_members synchronized when legacy profiles.role or person_id changes.
create or replace function public.sync_profile_to_tree1_member() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t1 constant uuid := '00000000-0000-0000-0000-000000000001'::uuid;
begin
  if new.role in ('viewer', 'member', 'admin') then
    insert into public.tree_members (tree_id, user_id, role, person_id)
    values (
      t1,
      new.user_id,
      case new.role
        when 'admin' then 'owner'
        when 'member' then 'editor'
        else 'viewer'
      end,
      new.person_id
    )
    on conflict (tree_id, user_id) do update
      set role = excluded.role,
          person_id = excluded.person_id;
  elsif tg_op = 'UPDATE' and old.role in ('viewer', 'member', 'admin') and new.role = 'pending' then
    delete from public.tree_members where tree_id = t1 and user_id = new.user_id;
  end if;
  return new;
end $$;

drop trigger if exists sync_profile_to_tree1_member on public.profiles;
create trigger sync_profile_to_tree1_member
  after insert or update of role, person_id on public.profiles
  for each row execute function public.sync_profile_to_tree1_member();

-- Prevent removing or demoting the last owner of an existing tree.
create or replace function public.keep_one_tree_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'owner'
     and (tg_op = 'DELETE' or new.role <> 'owner')
     and exists (select 1 from public.trees where id = old.tree_id)
     and not exists (
       select 1 from public.tree_members
       where tree_id = old.tree_id and role = 'owner' and user_id <> old.user_id
     ) then
    raise exception 'At least one tree owner is required';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

drop trigger if exists keep_one_tree_owner on public.tree_members;
create trigger keep_one_tree_owner
  before update or delete on public.tree_members
  for each row execute function public.keep_one_tree_owner();

-- ---------- 3. Per-tree RLS helper functions --------------------------

-- Returns 'owner' | 'editor' | 'viewer' | null for the current authenticated user in p_tree_id.
create or replace function public.tree_role(p_tree_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select tm.role from public.tree_members tm
      where tm.tree_id = p_tree_id and tm.user_id = (select auth.uid())),
    case when p_tree_id = '00000000-0000-0000-0000-000000000001'::uuid then
      (select case p.role
         when 'admin' then 'owner'
         when 'member' then 'editor'
         when 'viewer' then 'viewer'
         else null
       end
       from public.profiles p
       where p.user_id = (select auth.uid()))
    else null end
  )
$$;

create or replace function public.can_read_tree(p_tree_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.tree_role(p_tree_id) in ('viewer', 'editor', 'owner')
$$;

create or replace function public.can_edit_tree(p_tree_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.tree_role(p_tree_id) in ('editor', 'owner')
$$;

create or replace function public.is_tree_owner(p_tree_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.tree_role(p_tree_id) = 'owner'
$$;

-- Extract tree_id from a Storage object path:
--   trees/<uuid>/... -> <uuid>
--   legacy paths (no trees/ prefix) -> Tree #1
--   malformed trees/<non-uuid>/... -> null (denied by RLS)
create or replace function public.storage_tree_id(object_name text) returns uuid
language sql immutable set search_path = public as $$
  select case
    when object_name ~ '^trees/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/'
      then substring(object_name from '^trees/([0-9a-fA-F-]{36})/')::uuid
    when object_name like 'trees/%'
      then null
    else '00000000-0000-0000-0000-000000000001'::uuid
  end
$$;

-- ---------- 4. Grants & Row Level Security ----------------------------

grant select, insert, update, delete on
  public.trees,
  public.tree_members,
  public.tree_invites,
  public.user_api_keys,
  public.research_runs,
  public.research_proposals,
  public.tree_connections
to authenticated;

revoke all on
  public.trees,
  public.tree_members,
  public.tree_invites,
  public.user_api_keys,
  public.research_runs,
  public.research_proposals,
  public.tree_connections
from anon;

alter table public.trees enable row level security;
alter table public.tree_members enable row level security;
alter table public.tree_invites enable row level security;
alter table public.user_api_keys enable row level security;
alter table public.research_runs enable row level security;
alter table public.research_proposals enable row level security;
alter table public.tree_connections enable row level security;

-- trees
drop policy if exists "members read trees" on public.trees;
drop policy if exists "authenticated create trees" on public.trees;
drop policy if exists "owners update trees" on public.trees;
drop policy if exists "owners delete trees" on public.trees;

create policy "members read trees" on public.trees
  for select to authenticated
  using (public.can_read_tree(id) or owner_id = (select auth.uid()));

create policy "authenticated create trees" on public.trees
  for insert to authenticated
  with check (owner_id = (select auth.uid()));

create policy "owners update trees" on public.trees
  for update to authenticated
  using (public.is_tree_owner(id))
  with check (public.is_tree_owner(id));

create policy "owners delete trees" on public.trees
  for delete to authenticated
  using (public.is_tree_owner(id));

-- tree_members
drop policy if exists "read own or tree memberships" on public.tree_members;
drop policy if exists "owners insert tree_members" on public.tree_members;
drop policy if exists "owners update tree_members" on public.tree_members;
drop policy if exists "owners delete tree_members" on public.tree_members;

create policy "read own or tree memberships" on public.tree_members
  for select to authenticated
  using (user_id = (select auth.uid()) or public.is_tree_owner(tree_id));

create policy "owners insert tree_members" on public.tree_members
  for insert to authenticated
  with check (
    public.is_tree_owner(tree_id)
    or (
      user_id = (select auth.uid())
      and role = 'owner'
      and exists (select 1 from public.trees t where t.id = tree_id and t.owner_id = (select auth.uid()))
    )
  );

create policy "owners update tree_members" on public.tree_members
  for update to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));

create policy "owners delete tree_members" on public.tree_members
  for delete to authenticated
  using (public.is_tree_owner(tree_id) or user_id = (select auth.uid()));

-- tree_invites
drop policy if exists "owners manage tree_invites" on public.tree_invites;
create policy "owners manage tree_invites" on public.tree_invites
  for all to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));

-- user_api_keys (strictly private to owning user)
drop policy if exists "users manage own api keys" on public.user_api_keys;
create policy "users manage own api keys" on public.user_api_keys
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- research_runs (user sees own runs; tree owners see runs for their tree)
drop policy if exists "read own or tree owner research_runs" on public.research_runs;
drop policy if exists "editors create research_runs" on public.research_runs;
drop policy if exists "update own or owner research_runs" on public.research_runs;
drop policy if exists "delete own or owner research_runs" on public.research_runs;

create policy "read own or tree owner research_runs" on public.research_runs
  for select to authenticated
  using (
    (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
    or public.is_tree_owner(tree_id)
  );

create policy "editors create research_runs" on public.research_runs
  for insert to authenticated
  with check (created_by = (select auth.uid()) and public.can_edit_tree(tree_id));

create policy "update own or owner research_runs" on public.research_runs
  for update to authenticated
  using (created_by = (select auth.uid()) or public.is_tree_owner(tree_id))
  with check (created_by = (select auth.uid()) or public.is_tree_owner(tree_id));

create policy "delete own or owner research_runs" on public.research_runs
  for delete to authenticated
  using (created_by = (select auth.uid()) or public.is_tree_owner(tree_id));

-- research_proposals (strictly private to creating user within their tree)
drop policy if exists "users manage own research_proposals" on public.research_proposals;
create policy "users manage own research_proposals" on public.research_proposals
  for all to authenticated
  using (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
  with check (created_by = (select auth.uid()) and public.can_edit_tree(tree_id));

-- tree_connections (owners of either side can read and update their side)
drop policy if exists "owners read tree_connections" on public.tree_connections;
drop policy if exists "owners update tree_connections" on public.tree_connections;
drop policy if exists "owners insert tree_connections" on public.tree_connections;
drop policy if exists "owners delete tree_connections" on public.tree_connections;

create policy "owners read tree_connections" on public.tree_connections
  for select to authenticated
  using (public.is_tree_owner(source_tree_id) or public.is_tree_owner(target_tree_id));

create policy "owners insert tree_connections" on public.tree_connections
  for insert to authenticated
  with check (public.is_tree_owner(source_tree_id) or public.is_tree_owner(target_tree_id));

create policy "owners update tree_connections" on public.tree_connections
  for update to authenticated
  using (public.is_tree_owner(source_tree_id) or public.is_tree_owner(target_tree_id))
  with check (public.is_tree_owner(source_tree_id) or public.is_tree_owner(target_tree_id));

create policy "owners delete tree_connections" on public.tree_connections
  for delete to authenticated
  using (public.is_tree_owner(source_tree_id) or public.is_tree_owner(target_tree_id));

-- ---------- 5. Per-tree RLS policies on existing tables ---------------

-- people
drop policy if exists "members read people" on public.people;
drop policy if exists "admins write people" on public.people;
create policy "members read people" on public.people
  for select to authenticated
  using (public.can_read_tree(tree_id));
create policy "admins write people" on public.people
  for all to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));

-- unions
drop policy if exists "members read unions" on public.unions;
drop policy if exists "admins write unions" on public.unions;
create policy "members read unions" on public.unions
  for select to authenticated
  using (public.can_read_tree(tree_id));
create policy "admins write unions" on public.unions
  for all to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));

-- suggestions
drop policy if exists "members suggest" on public.suggestions;
drop policy if exists "read own suggestions or admin" on public.suggestions;
drop policy if exists "admins decide suggestions" on public.suggestions;
drop policy if exists "admins delete suggestions" on public.suggestions;

create policy "members suggest" on public.suggestions
  for insert to authenticated
  with check (public.can_edit_tree(tree_id) and created_by = (select auth.uid()));
create policy "read own suggestions or admin" on public.suggestions
  for select to authenticated
  using (
    (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
    or public.is_tree_owner(tree_id)
  );
create policy "admins decide suggestions" on public.suggestions
  for update to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));
create policy "admins delete suggestions" on public.suggestions
  for delete to authenticated
  using (public.is_tree_owner(tree_id));

-- findings
drop policy if exists "admins findings" on public.findings;
create policy "admins findings" on public.findings
  for all to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));

-- finding_decisions
drop policy if exists "admins finding decisions" on public.finding_decisions;
create policy "admins finding decisions" on public.finding_decisions
  for all to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));

-- pending_users
drop policy if exists "admins manage pending_users" on public.pending_users;
create policy "admins manage pending_users" on public.pending_users
  for all to authenticated
  using (public.is_tree_owner(tree_id))
  with check (public.is_tree_owner(tree_id));

-- ---------- 6. Storage scoping by tree_id -----------------------------

drop policy if exists "members upload photos" on storage.objects;
drop policy if exists "admins delete photos" on storage.objects;
drop policy if exists "admins list photos" on storage.objects;

create policy "members upload photos" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'photos'
    and public.can_edit_tree(public.storage_tree_id(name))
  );

create policy "admins delete photos" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'photos'
    and public.is_tree_owner(public.storage_tree_id(name))
  );

create policy "admins list photos" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'photos'
    and public.is_tree_owner(public.storage_tree_id(name))
  );

-- ---------- 7. Tree-scoped RPCs (backward compatible defaults) --------

drop function if exists public.tree_names();
create or replace function public.tree_names(
  p_tree_id uuid default '00000000-0000-0000-0000-000000000001'::uuid
) returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.profiles where user_id = (select auth.uid()))
         and (
           public.can_read_tree(p_tree_id)
           or exists (select 1 from public.trees t where t.id = p_tree_id and t.visibility = 'public')
         )
    then jsonb_build_object(
      'people', coalesce((
        select jsonb_object_agg(id, jsonb_strip_nulls(jsonb_build_object(
          'id', id,
          'firstName', coalesce(data ->> 'firstName', ''),
          'lastName', coalesce(data ->> 'lastName', ''),
          'firstNameHe', data ->> 'firstNameHe',
          'lastNameHe', data ->> 'lastNameHe',
          'middleName', data ->> 'middleName',
          'middleNameHe', data ->> 'middleNameHe',
          'nickname', data ->> 'nickname',
          'nicknameHe', data ->> 'nicknameHe',
          'marriedName', data ->> 'marriedName',
          'marriedNameHe', data ->> 'marriedNameHe',
          'nativeLang', data ->> 'nativeLang',
          'sex', coalesce(data ->> 'sex', 'U'),
          'deceased', false)))
        from public.people
        where tree_id = p_tree_id), '{}'::jsonb),
      'unions', coalesce((
        select jsonb_object_agg(id, jsonb_strip_nulls(jsonb_build_object(
          'id', id,
          'partners', data -> 'partners',
          'children', data -> 'children',
          'kind', data -> 'kind',
          'divorced', data -> 'divorced')))
        from public.unions
        where tree_id = p_tree_id), '{}'::jsonb))
  end
$$;

drop function if exists public.guest_tree();
create or replace function public.guest_tree(
  p_tree_id uuid default '00000000-0000-0000-0000-000000000001'::uuid
) returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.trees t where t.id = p_tree_id and t.visibility = 'public')
    then jsonb_build_object(
      'home', coalesce(
        (select t.home_person_id from public.trees t where t.id = p_tree_id),
        (select tm.person_id from public.tree_members tm
          where tm.tree_id = p_tree_id and tm.role = 'owner' and tm.person_id is not null
          order by tm.joined_at asc limit 1),
        (select person_id from public.profiles
          where role = 'admin' and person_id is not null order by created_at limit 1)
      ),
      'people', coalesce((
        select jsonb_object_agg(id,
          case when coalesce((data ->> 'deceased')::boolean, false)
            then data || jsonb_build_object('id', id, 'documents', coalesce((
              select jsonb_agg(d) from jsonb_array_elements(coalesce(data -> 'documents', '[]'::jsonb)) d
              where not coalesce((d ->> 'fromSource')::boolean, false)), '[]'::jsonb))
            else jsonb_strip_nulls(jsonb_build_object(
              'id', id,
              'firstName', coalesce(data ->> 'firstName', ''),
              'lastName', coalesce(data ->> 'lastName', ''),
              'firstNameHe', data ->> 'firstNameHe',
              'lastNameHe', data ->> 'lastNameHe',
              'middleName', data ->> 'middleName',
              'middleNameHe', data ->> 'middleNameHe',
              'nickname', data ->> 'nickname',
              'nicknameHe', data ->> 'nicknameHe',
              'marriedName', data ->> 'marriedName',
              'marriedNameHe', data ->> 'marriedNameHe',
              'nativeLang', data ->> 'nativeLang',
              'sex', coalesce(data ->> 'sex', 'U'),
              'deceased', false))
          end)
        from public.people
        where tree_id = p_tree_id), '{}'::jsonb),
      'unions', coalesce((
        select jsonb_object_agg(id, jsonb_strip_nulls(jsonb_build_object(
          'id', id,
          'partners', data -> 'partners',
          'children', data -> 'children',
          'kind', data -> 'kind',
          'divorced', data -> 'divorced')))
        from public.unions
        where tree_id = p_tree_id), '{}'::jsonb))
    else jsonb_build_object('home', null, 'people', '{}'::jsonb, 'unions', '{}'::jsonb)
  end
$$;

revoke execute on function public.guest_tree(uuid) from public;
grant execute on function public.guest_tree(uuid) to anon, authenticated;

revoke execute on function public.tree_names(uuid) from public, anon;
grant execute on function public.tree_names(uuid) to authenticated;

revoke execute on function public.tree_role(uuid) from public, anon;
revoke execute on function public.can_read_tree(uuid) from public, anon;
revoke execute on function public.can_edit_tree(uuid) from public, anon;
revoke execute on function public.is_tree_owner(uuid) from public, anon;
grant execute on function public.tree_role(uuid) to authenticated;
grant execute on function public.can_read_tree(uuid) to authenticated;
grant execute on function public.can_edit_tree(uuid) to authenticated;
grant execute on function public.is_tree_owner(uuid) to authenticated;
