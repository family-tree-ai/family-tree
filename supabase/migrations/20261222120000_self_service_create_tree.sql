-- =====================================================================
-- Issue #23: Self-Service Tree Creation RPC for 3-Step Onboarding &
-- Browser GEDCOM Import.
--
-- Security guarantees:
--   - Authenticated, non-suspended users can create a new tree and
--     immediately become its `owner` with initial people/unions inserted
--     atomically in one transaction.
--   - `profiles.registered_at` is stamped so newly onboarded users do
--     not loop back to the legacy Tree #1 claim form.
-- =====================================================================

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
  clean_name text := btrim(coalesce(p_name, ''));
  clean_vis text := case when p_visibility in ('public', 'private') then p_visibility else 'public' end;
  is_suspended boolean := false;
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

revoke execute on function public.create_my_tree(text, jsonb, jsonb, text, text) from public, anon;
grant execute on function public.create_my_tree(text, jsonb, jsonb, text, text) to authenticated;
