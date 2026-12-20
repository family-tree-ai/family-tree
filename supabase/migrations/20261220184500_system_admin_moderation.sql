-- =====================================================================
-- Issue #39: System Admin — Moderation, Job Cancellation, Quota Overrides
-- & GDPR / Support Takedown Actions.
--
-- Every operator RPC:
--   1. Verifies `public.is_system_admin()`.
--   2. Requires a non-empty `p_reason` note.
--   3. Writes an immutable entry to `public.audit_logs`.
-- =====================================================================

-- ---------- 1. Suspension & quota override columns --------------------

alter table public.profiles
  add column if not exists suspended_at timestamptz,
  add column if not exists suspended_reason text,
  add column if not exists storage_quota_mb int check (storage_quota_mb is null or storage_quota_mb > 0);

alter table public.trees
  add column if not exists suspended_at timestamptz,
  add column if not exists suspended_reason text,
  add column if not exists storage_quota_mb int check (storage_quota_mb is null or storage_quota_mb > 0);

-- ---------- 2. Enforce suspensions immediately in tree_role & guest_tree

create or replace function public.tree_role(p_tree_id uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.trees t where t.id = p_tree_id and t.suspended_at is not null) then null
    when exists (select 1 from public.profiles pr where pr.user_id = (select auth.uid()) and pr.suspended_at is not null) then null
    else coalesce(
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
  end
$$;

create or replace function public.guest_tree(
  p_tree_id uuid default '00000000-0000-0000-0000-000000000001'::uuid
) returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when exists (
      select 1 from public.trees t
      where t.id = p_tree_id and t.visibility = 'public' and t.suspended_at is null
    )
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

-- ---------- 3. System Admin Job Controls ------------------------------

create or replace function public.system_admin_list_jobs(
  p_status text default null,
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
      select id, tree_id, created_by, person_id, provider, model, status, error_message, started_at, completed_at, created_at
      from public.research_runs
      where (p_status is null or p_status = '' or status = p_status)
      order by created_at desc
      limit lim
    ) t
  ), '[]'::jsonb);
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
           error_message = 'Cancelled by system admin: ' || clean_reason,
           completed_at = now()
     where id = p_run_id
    returning * into row_out;
  else
    update public.research_runs
       set status = 'queued',
           error_message = null,
           started_at = null,
           completed_at = null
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

-- ---------- 4. System Admin Moderation & Quota Controls ---------------

create or replace function public.system_admin_set_tree_suspension(
  p_tree_id uuid,
  p_suspend boolean,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  clean_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if length(clean_reason) < 3 then
    raise exception 'A reason note is required';
  end if;

  update public.trees
     set suspended_at = case when p_suspend then now() else null end,
         suspended_reason = case when p_suspend then clean_reason else null end,
         updated_at = now()
   where id = p_tree_id;

  if not found then
    raise exception 'Tree not found';
  end if;

  perform public.record_audit_event(
    case when p_suspend then 'moderation.tree_suspended' else 'moderation.tree_unsuspended' end,
    case when p_suspend then 'warn' else 'info' end,
    p_tree_id,
    p_tree_id::text,
    jsonb_build_object('suspended', p_suspend, 'reason', clean_reason)
  );

  return jsonb_build_object('tree_id', p_tree_id, 'suspended', p_suspend);
end $$;

create or replace function public.system_admin_set_user_suspension(
  p_user_id uuid,
  p_suspend boolean,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  clean_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if length(clean_reason) < 3 then
    raise exception 'A reason note is required';
  end if;
  if p_suspend and exists (select 1 from public.system_admins sa where sa.user_id = p_user_id) then
    raise exception 'Cannot suspend a system_admin account';
  end if;

  update public.profiles
     set suspended_at = case when p_suspend then now() else null end,
         suspended_reason = case when p_suspend then clean_reason else null end
   where user_id = p_user_id;

  if not found then
    raise exception 'User profile not found';
  end if;

  perform public.record_audit_event(
    case when p_suspend then 'moderation.user_suspended' else 'moderation.user_unsuspended' end,
    case when p_suspend then 'warn' else 'info' end,
    null,
    p_user_id::text,
    jsonb_build_object('suspended', p_suspend, 'reason', clean_reason)
  );

  return jsonb_build_object('user_id', p_user_id, 'suspended', p_suspend);
end $$;

create or replace function public.system_admin_revoke_invite(
  p_code text,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  clean_reason text := btrim(coalesce(p_reason, ''));
  inv public.tree_invites;
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if length(clean_reason) < 3 then
    raise exception 'A reason note is required';
  end if;

  update public.tree_invites
     set revoked_at = coalesce(revoked_at, now())
   where code = btrim(p_code)
  returning * into inv;

  if not found then
    raise exception 'Invite code not found';
  end if;

  perform public.record_audit_event(
    'moderation.invite_revoked',
    'warn',
    inv.tree_id,
    inv.id::text,
    jsonb_build_object('code', inv.code, 'reason', clean_reason)
  );

  return jsonb_build_object('invite_id', inv.id, 'tree_id', inv.tree_id, 'revoked_at', inv.revoked_at);
end $$;

create or replace function public.system_admin_set_tree_quota(
  p_tree_id uuid,
  p_quota_mb int,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  clean_reason text := btrim(coalesce(p_reason, ''));
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if length(clean_reason) < 3 then
    raise exception 'A reason note is required';
  end if;
  if p_quota_mb is not null and p_quota_mb <= 0 then
    raise exception 'Quota must be a positive number of MB';
  end if;

  update public.trees
     set storage_quota_mb = p_quota_mb,
         updated_at = now()
   where id = p_tree_id;

  if not found then
    raise exception 'Tree not found';
  end if;

  perform public.record_audit_event(
    'moderation.tree_quota_updated',
    'info',
    p_tree_id,
    p_tree_id::text,
    jsonb_build_object('storage_quota_mb', p_quota_mb, 'reason', clean_reason)
  );

  return jsonb_build_object('tree_id', p_tree_id, 'storage_quota_mb', p_quota_mb);
end $$;

-- ---------- 5. GDPR / Support Takedown Cascade Cleanup ----------------

create or replace function public.system_admin_takedown_tree(
  p_tree_id uuid,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = public, storage as $$
declare
  clean_reason text := btrim(coalesce(p_reason, ''));
  deleted_objects int := 0;
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if length(clean_reason) < 3 then
    raise exception 'A reason note is required';
  end if;
  if p_tree_id = '00000000-0000-0000-0000-000000000001'::uuid then
    raise exception 'Refusing to takedown default Tree #1 via automated RPC';
  end if;

  delete from storage.objects
   where bucket_id = 'photos'
     and name like 'trees/' || p_tree_id::text || '/%';
  get diagnostics deleted_objects = row_count;

  delete from public.trees where id = p_tree_id;
  if not found then
    raise exception 'Tree not found';
  end if;

  perform public.record_audit_event(
    'takedown.tree_deleted',
    'warn',
    null,
    p_tree_id::text,
    jsonb_build_object('deleted_storage_objects', deleted_objects, 'reason', clean_reason)
  );

  return jsonb_build_object('tree_id', p_tree_id, 'deleted_storage_objects', deleted_objects);
end $$;

create or replace function public.system_admin_gdpr_purge_user_keys(
  p_user_id uuid,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path = public, vault as $$
declare
  clean_reason text := btrim(coalesce(p_reason, ''));
  secret_ids uuid[];
  purged_count int := 0;
begin
  if not public.is_system_admin() then
    raise exception 'System admin access required';
  end if;
  if length(clean_reason) < 3 then
    raise exception 'A reason note is required';
  end if;

  select array_agg(vault_secret_id) into secret_ids
    from public.user_api_keys
   where user_id = p_user_id and vault_secret_id is not null;

  delete from public.user_api_keys where user_id = p_user_id;
  get diagnostics purged_count = row_count;

  if secret_ids is not null then
    delete from vault.secrets where id = any(secret_ids);
  end if;

  perform public.record_audit_event(
    'takedown.user_vault_purged',
    'warn',
    null,
    p_user_id::text,
    jsonb_build_object('purged_keys', purged_count, 'reason', clean_reason)
  );

  return jsonb_build_object('user_id', p_user_id, 'purged_keys', purged_count);
end $$;

revoke execute on function public.system_admin_list_jobs(text, int) from public, anon;
revoke execute on function public.system_admin_cancel_or_requeue_job(uuid, text, text) from public, anon;
revoke execute on function public.system_admin_set_tree_suspension(uuid, boolean, text) from public, anon;
revoke execute on function public.system_admin_set_user_suspension(uuid, boolean, text) from public, anon;
revoke execute on function public.system_admin_revoke_invite(text, text) from public, anon;
revoke execute on function public.system_admin_set_tree_quota(uuid, int, text) from public, anon;
revoke execute on function public.system_admin_takedown_tree(uuid, text) from public, anon;
revoke execute on function public.system_admin_gdpr_purge_user_keys(uuid, text) from public, anon;

grant execute on function public.system_admin_list_jobs(text, int) to authenticated;
grant execute on function public.system_admin_cancel_or_requeue_job(uuid, text, text) to authenticated;
grant execute on function public.system_admin_set_tree_suspension(uuid, boolean, text) to authenticated;
grant execute on function public.system_admin_set_user_suspension(uuid, boolean, text) to authenticated;
grant execute on function public.system_admin_revoke_invite(text, text) to authenticated;
grant execute on function public.system_admin_set_tree_quota(uuid, int, text) to authenticated;
grant execute on function public.system_admin_takedown_tree(uuid, text) to authenticated;
grant execute on function public.system_admin_gdpr_purge_user_keys(uuid, text) to authenticated;
