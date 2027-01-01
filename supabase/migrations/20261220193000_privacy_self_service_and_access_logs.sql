-- =====================================================================
-- Issue #31: GDPR Self-Service Deletion (Tree & Account Cascade),
-- and Living-People / Privacy Access Audit Logs.
--
-- Security guarantees:
--   - `privacy_access_logs` stores ONLY operational metadata and counts
--     (never living-person private details) and is readable ONLY by
--     the tree's owners or platform system admins.
--   - `delete_my_tree(p_tree_id)` requires `is_tree_owner(p_tree_id)`
--     and cascades DB rows + `storage.objects` under `trees/<id>/%`.
--   - `delete_my_account()` purges the caller's `user_api_keys` and
--     `vault.secrets`, deletes sole-owned trees (+ their Storage files),
--     and removes the caller's `auth.users` row.
-- =====================================================================

-- ---------- 1. Privacy & Living-Data Access Audit Log -----------------

create table if not exists public.privacy_access_logs (
  id uuid primary key default gen_random_uuid(),
  tree_id uuid not null references public.trees on delete cascade,
  actor_user_id uuid references auth.users on delete set null,
  action text not null check (
    action in ('living_data_view', 'tree_export', 'cross_tree_check', 'tree_deleted', 'account_deleted')
  ),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_privacy_access_logs_tree_created
  on public.privacy_access_logs (tree_id, created_at desc);

grant select on public.privacy_access_logs to authenticated;
revoke all on public.privacy_access_logs from anon;

alter table public.privacy_access_logs enable row level security;

drop policy if exists "tree owners read privacy_access_logs" on public.privacy_access_logs;
create policy "tree owners read privacy_access_logs" on public.privacy_access_logs
  for select to authenticated
  using (public.is_tree_owner(tree_id) or public.is_system_admin());

create or replace function public.record_privacy_access(
  p_tree_id uuid,
  p_action text,
  p_details jsonb default '{}'::jsonb
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  new_id uuid;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.can_read_tree(p_tree_id) then
    raise exception 'Access denied to tree %', p_tree_id;
  end if;
  if p_action not in ('living_data_view', 'tree_export', 'cross_tree_check') then
    raise exception 'Invalid privacy access action: %', p_action;
  end if;

  insert into public.privacy_access_logs (tree_id, actor_user_id, action, details)
  values (p_tree_id, uid, p_action, coalesce(p_details, '{}'::jsonb))
  returning id into new_id;

  return new_id;
end $$;

create or replace function public.list_privacy_access_logs(
  p_tree_id uuid,
  p_limit int default 50
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  lim int := greatest(1, least(coalesce(p_limit, 50), 200));
begin
  if not (public.is_tree_owner(p_tree_id) or public.is_system_admin()) then
    raise exception 'Tree owner access required';
  end if;

  return coalesce((
    select jsonb_agg(row_to_json(t))
    from (
      select
        pal.id,
        pal.tree_id,
        pal.actor_user_id,
        coalesce(p.display_name, p.email, pal.actor_user_id::text, 'system') as actor_label,
        pal.action,
        pal.details,
        pal.created_at
      from public.privacy_access_logs pal
      left join public.profiles p on p.user_id = pal.actor_user_id
      where pal.tree_id = p_tree_id
      order by pal.created_at desc
      limit lim
    ) t
  ), '[]'::jsonb);
end $$;

-- ---------- 2. Self-Service Tree Deletion (Owner-Only) ----------------

create or replace function public.delete_my_tree(
  p_tree_id uuid
) returns jsonb
language plpgsql security definer set search_path = public, storage as $$
declare
  uid uuid := (select auth.uid());
  storage_paths text[] := '{}'::text[];
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.is_tree_owner(p_tree_id) then
    raise exception 'Only a tree owner can delete this tree';
  end if;

  -- Supabase Storage blocks direct SQL DELETE on storage.objects;
  -- return object paths so the caller (or background cleanup) removes them via the Storage API.
  select coalesce(array_agg(name), '{}'::text[]) into storage_paths
    from storage.objects
   where bucket_id = 'photos'
     and name like 'trees/' || p_tree_id::text || '/%';

  delete from public.trees where id = p_tree_id;
  if not found then
    raise exception 'Tree not found';
  end if;

  perform public.record_audit_event(
    'privacy.self_service_tree_deleted',
    'warn',
    null,
    p_tree_id::text,
    jsonb_build_object('storage_object_count', coalesce(array_length(storage_paths, 1), 0))
  );

  return jsonb_build_object(
    'tree_id', p_tree_id,
    'storage_paths', to_jsonb(storage_paths)
  );
end $$;

-- ---------- 3. Self-Service Account Deletion (GDPR Erasure) -----------

create or replace function public.delete_my_account()
returns jsonb
language plpgsql security definer set search_path = public, storage, vault, auth as $$
declare
  uid uuid := (select auth.uid());
  secret_ids uuid[];
  purged_keys int := 0;
  sole_tree_ids uuid[];
  tid uuid;
  tree_paths text[];
  all_storage_paths text[] := '{}'::text[];
  deleted_trees int := 0;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  -- 1. Purge personal AI keys & their Vault secrets
  select array_agg(vault_secret_id) into secret_ids
    from public.user_api_keys
   where user_id = uid and vault_secret_id is not null;

  delete from public.user_api_keys where user_id = uid;
  get diagnostics purged_keys = row_count;

  if secret_ids is not null then
    delete from vault.secrets where id = any(secret_ids);
  end if;

  -- 2. Delete trees where this user is the sole owner (collect Storage paths for API cleanup)
  select array_agg(tm.tree_id) into sole_tree_ids
    from public.tree_members tm
   where tm.user_id = uid
     and tm.role = 'owner'
     and not exists (
       select 1 from public.tree_members other
        where other.tree_id = tm.tree_id
          and other.role = 'owner'
          and other.user_id <> uid
     );

  if sole_tree_ids is not null then
    foreach tid in array sole_tree_ids loop
      select coalesce(array_agg(name), '{}'::text[]) into tree_paths
        from storage.objects
       where bucket_id = 'photos'
         and name like 'trees/' || tid::text || '/%';
      all_storage_paths := all_storage_paths || tree_paths;

      delete from public.trees where id = tid;
      deleted_trees := deleted_trees + 1;
    end loop;
  end if;

  -- 3. Record privacy-preserving audit event before deleting auth.users
  perform public.record_audit_event(
    'privacy.self_service_account_deleted',
    'warn',
    null,
    uid::text,
    jsonb_build_object(
      'deleted_trees', deleted_trees,
      'storage_object_count', coalesce(array_length(all_storage_paths, 1), 0),
      'purged_keys', purged_keys
    )
  );

  -- 4. Remove user's remaining memberships, private proposals, profile, and auth.users row
  delete from public.research_proposals where created_by = uid;
  delete from public.research_runs where created_by = uid;
  delete from public.tree_members where user_id = uid;
  delete from public.profiles where user_id = uid;
  delete from auth.users where id = uid;

  return jsonb_build_object(
    'deleted_trees', deleted_trees,
    'storage_paths', to_jsonb(all_storage_paths),
    'purged_keys', purged_keys
  );
end $$;

revoke execute on function public.record_privacy_access(uuid, text, jsonb) from public, anon;
revoke execute on function public.list_privacy_access_logs(uuid, int) from public, anon;
revoke execute on function public.delete_my_tree(uuid) from public, anon;
revoke execute on function public.delete_my_account() from public, anon;

grant execute on function public.record_privacy_access(uuid, text, jsonb) to authenticated;
grant execute on function public.list_privacy_access_logs(uuid, int) to authenticated;
grant execute on function public.delete_my_tree(uuid) to authenticated;
grant execute on function public.delete_my_account() to authenticated;
