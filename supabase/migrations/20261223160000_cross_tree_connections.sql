-- =====================================================================
-- Issue #28: Nightly Cross-Tree Connection Finder & Mutual-Consent Linking
--
-- Extends public.tree_connections for reversible disconnect, AI close-call
-- verification metadata, and email notifications; adds strict deceased-only
-- RPCs for listing/deciding connections, fetching linked deceased branches,
-- and running the nightly Connection Finder background job.
-- =====================================================================

-- ---------- 1. Expand tree_connections schema -------------------------

alter table public.tree_connections
  add column if not exists linked_at timestamptz,
  add column if not exists disconnected_at timestamptz,
  add column if not exists disconnected_by uuid references auth.users on delete set null,
  add column if not exists ai_verified boolean not null default false,
  add column if not exists ai_verdict jsonb,
  add column if not exists last_scanned_at timestamptz,
  add column if not exists source_notified_at timestamptz,
  add column if not exists target_notified_at timestamptz;

alter table public.tree_connections
  drop constraint if exists tree_connections_status_check;

alter table public.tree_connections
  add constraint tree_connections_status_check
  check (status in ('suggested', 'source_approved', 'target_approved', 'linked', 'rejected', 'disconnected'));

create index if not exists idx_tree_connections_linked
  on public.tree_connections (status)
  where status = 'linked';

create index if not exists idx_tree_connections_score
  on public.tree_connections (match_score desc nulls last);

-- Allow all tree members (viewer/editor/owner) to see 'linked' connections for their tree,
-- while restricting pending/rejected/disconnected candidates strictly to tree owners.
drop policy if exists "owners read tree_connections" on public.tree_connections;
create policy "members read linked or owners read all tree_connections" on public.tree_connections
  for select to authenticated
  using (
    public.is_tree_owner(source_tree_id)
    or public.is_tree_owner(target_tree_id)
    or (
      status = 'linked'
      and (public.can_read_tree(source_tree_id) or public.can_read_tree(target_tree_id))
    )
  );

-- ---------- 2. Email notification queue for connection matches --------

create table if not exists public.connection_notifications (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references public.tree_connections (id) on delete cascade,
  recipient_user_id uuid not null references auth.users on delete cascade,
  recipient_email text not null,
  tree_id uuid not null references public.trees (id) on delete cascade,
  kind text not null check (kind in ('new_match', 'consent_requested', 'linked', 'disconnected')),
  status text not null default 'queued' check (status in ('queued', 'sent', 'skipped', 'failed')),
  error_message text,
  sent_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_connection_notifications_status
  on public.connection_notifications (status, created_at asc);

create index if not exists idx_connection_notifications_tree
  on public.connection_notifications (tree_id, created_at desc);

create index if not exists idx_connection_notifications_recipient
  on public.connection_notifications (recipient_user_id);

grant select on public.connection_notifications to authenticated;
revoke all on public.connection_notifications from anon;

alter table public.connection_notifications enable row level security;

drop policy if exists "owners read connection_notifications" on public.connection_notifications;
create policy "owners read connection_notifications" on public.connection_notifications
  for select to authenticated
  using (
    recipient_user_id = (select auth.uid())
    or public.is_tree_owner(tree_id)
    or public.is_system_admin()
  );

-- ---------- 3. Internal helper: safe deceased-only person snapshot ----

create or replace function public.connection_person_snapshot(
  p_tree_id uuid,
  p_person_id text
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  pdata jsonb;
  spouse_names jsonb;
  child_names jsonb;
  parent_names jsonb;
begin
  select p.data into pdata
  from public.people p
  where p.tree_id = p_tree_id
    and p.id = p_person_id
    and coalesce((p.data ->> 'deceased')::boolean, false) = true;

  if pdata is null then
    return null;
  end if;

  -- Deceased spouses only (never expose living spouses across trees)
  select coalesce(jsonb_agg(distinct trim(coalesce(sp.data ->> 'firstName', '') || ' ' || coalesce(sp.data ->> 'lastName', ''))), '[]'::jsonb)
    into spouse_names
  from public.unions u
  join public.people sp
    on sp.tree_id = p_tree_id
   and sp.id <> p_person_id
   and sp.id = any(array(select jsonb_array_elements_text(coalesce(u.data -> 'partners', '[]'::jsonb))))
   and coalesce((sp.data ->> 'deceased')::boolean, false) = true
  where u.tree_id = p_tree_id
    and coalesce(u.data -> 'partners', '[]'::jsonb) ? p_person_id;

  -- Deceased children only (never expose living children across trees)
  select coalesce(jsonb_agg(distinct trim(coalesce(ch.data ->> 'firstName', '') || ' ' || coalesce(ch.data ->> 'lastName', ''))), '[]'::jsonb)
    into child_names
  from public.unions u
  join public.people ch
    on ch.tree_id = p_tree_id
   and ch.id = any(array(select jsonb_array_elements_text(coalesce(u.data -> 'children', '[]'::jsonb))))
   and coalesce((ch.data ->> 'deceased')::boolean, false) = true
  where u.tree_id = p_tree_id
    and coalesce(u.data -> 'partners', '[]'::jsonb) ? p_person_id;

  -- Deceased parents only
  select coalesce(jsonb_agg(distinct trim(coalesce(pr.data ->> 'firstName', '') || ' ' || coalesce(pr.data ->> 'lastName', ''))), '[]'::jsonb)
    into parent_names
  from public.unions u
  join public.people pr
    on pr.tree_id = p_tree_id
   and pr.id = any(array(select jsonb_array_elements_text(coalesce(u.data -> 'partners', '[]'::jsonb))))
   and coalesce((pr.data ->> 'deceased')::boolean, false) = true
  where u.tree_id = p_tree_id
    and coalesce(u.data -> 'children', '[]'::jsonb) ? p_person_id;

  return jsonb_build_object(
    'id', p_person_id,
    'firstName', coalesce(pdata ->> 'firstName', ''),
    'lastName', coalesce(pdata ->> 'lastName', ''),
    'firstNameHe', pdata ->> 'firstNameHe',
    'lastNameHe', pdata ->> 'lastNameHe',
    'marriedName', pdata ->> 'marriedName',
    'marriedNameHe', pdata ->> 'marriedNameHe',
    'nativeLang', pdata ->> 'nativeLang',
    'sex', coalesce(pdata ->> 'sex', 'U'),
    'birthDate', pdata -> 'birth' ->> 'date',
    'birthPlace', pdata -> 'birth' ->> 'place',
    'deathDate', pdata -> 'death' ->> 'date',
    'deathPlace', pdata -> 'death' ->> 'place',
    'spouses', coalesce(spouse_names, '[]'::jsonb),
    'children', coalesce(child_names, '[]'::jsonb),
    'parents', coalesce(parent_names, '[]'::jsonb)
  );
end $$;

revoke execute on function public.connection_person_snapshot(uuid, text) from public, anon, authenticated;

-- ---------- 4. Internal helper: enqueue owner notifications -----------

create or replace function public.enqueue_connection_notifications(
  p_connection_id uuid,
  p_tree_id uuid,
  p_kind text
) returns int
language plpgsql security definer set search_path = public as $$
declare
  inserted_count int := 0;
begin
  insert into public.connection_notifications (
    connection_id,
    recipient_user_id,
    recipient_email,
    tree_id,
    kind,
    status
  )
  select
    p_connection_id,
    tm.user_id,
    pr.email,
    p_tree_id,
    p_kind,
    case when public.should_notify_user(tm.user_id, 'connection_match') then 'queued' else 'skipped' end
  from public.tree_members tm
  join public.profiles pr on pr.user_id = tm.user_id
  where tm.tree_id = p_tree_id
    and tm.role = 'owner'
    and pr.email is not null
    and btrim(pr.email) <> '';

  get diagnostics inserted_count = row_count;
  return inserted_count;
end $$;

revoke execute on function public.enqueue_connection_notifications(uuid, uuid, text) from public, anon, authenticated;

-- ---------- 5. Client RPC: list_tree_connections ----------------------

create or replace function public.list_tree_connections(
  p_tree_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  is_owner boolean;
  result jsonb;
begin
  if not public.can_read_tree(p_tree_id) then
    raise exception 'Access denied to tree';
  end if;

  is_owner := public.is_tree_owner(p_tree_id);

  select coalesce(jsonb_agg(row_obj order by sort_rank asc, match_score desc nulls last, created_at desc), '[]'::jsonb)
    into result
  from (
    select
      case tc.status
        when 'source_approved' then case when tc.target_tree_id = p_tree_id then 1 else 3 end
        when 'target_approved' then case when tc.source_tree_id = p_tree_id then 1 else 3 end
        when 'suggested' then 2
        when 'linked' then 4
        else 5
      end as sort_rank,
      tc.match_score,
      tc.created_at,
      jsonb_build_object(
        'id', tc.id,
        'status', tc.status,
        'match_score', tc.match_score,
        'match_details', coalesce(tc.match_details, '{}'::jsonb),
        'ai_verified', tc.ai_verified,
        'ai_verdict', tc.ai_verdict,
        'my_side', case when tc.source_tree_id = p_tree_id then 'source' else 'target' end,
        'my_tree_id', p_tree_id,
        'my_tree_name', case when tc.source_tree_id = p_tree_id then st.name else tt.name end,
        'other_tree_id', case when tc.source_tree_id = p_tree_id then tc.target_tree_id else tc.source_tree_id end,
        'other_tree_name', case when tc.source_tree_id = p_tree_id then tt.name else st.name end,
        'my_person_id', case when tc.source_tree_id = p_tree_id then tc.source_person_id else tc.target_person_id end,
        'other_person_id', case when tc.source_tree_id = p_tree_id then tc.target_person_id else tc.source_person_id end,
        'my_person', public.connection_person_snapshot(
          p_tree_id,
          case when tc.source_tree_id = p_tree_id then tc.source_person_id else tc.target_person_id end
        ),
        'other_person', public.connection_person_snapshot(
          case when tc.source_tree_id = p_tree_id then tc.target_tree_id else tc.source_tree_id end,
          case when tc.source_tree_id = p_tree_id then tc.target_person_id else tc.source_person_id end
        ),
        'my_approved', case
          when tc.source_tree_id = p_tree_id then tc.status in ('source_approved', 'linked')
          else tc.status in ('target_approved', 'linked')
        end,
        'other_approved', case
          when tc.source_tree_id = p_tree_id then tc.status in ('target_approved', 'linked')
          else tc.status in ('source_approved', 'linked')
        end,
        'linked_at', tc.linked_at,
        'disconnected_at', tc.disconnected_at,
        'created_at', tc.created_at,
        'updated_at', tc.updated_at
      ) as row_obj
    from public.tree_connections tc
    join public.trees st on st.id = tc.source_tree_id
    join public.trees tt on tt.id = tc.target_tree_id
    where (tc.source_tree_id = p_tree_id or tc.target_tree_id = p_tree_id)
      and st.suspended_at is null
      and tt.suspended_at is null
      and (
        (is_owner and tc.status in ('suggested', 'source_approved', 'target_approved', 'linked'))
        or (not is_owner and tc.status = 'linked')
      )
      -- Strictly enforce deceased-only on both ends
      and exists (
        select 1 from public.people p1
        where p1.tree_id = tc.source_tree_id and p1.id = tc.source_person_id
          and coalesce((p1.data ->> 'deceased')::boolean, false) = true
      )
      and exists (
        select 1 from public.people p2
        where p2.tree_id = tc.target_tree_id and p2.id = tc.target_person_id
          and coalesce((p2.data ->> 'deceased')::boolean, false) = true
      )
  ) sub;

  return result;
end $$;

revoke execute on function public.list_tree_connections(uuid) from public, anon;
grant execute on function public.list_tree_connections(uuid) to authenticated;

-- ---------- 6. Client RPC: decide_tree_connection ---------------------

create or replace function public.decide_tree_connection(
  p_connection_id uuid,
  p_tree_id uuid,
  p_decision text
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  tc public.tree_connections;
  is_source boolean;
  owns_both boolean;
  other_tree uuid;
  new_status text;
  src_deceased boolean;
  tgt_deceased boolean;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  if p_decision not in ('approve', 'reject', 'disconnect') then
    raise exception 'Invalid decision: %', p_decision;
  end if;

  if not public.is_tree_owner(p_tree_id) then
    raise exception 'Only tree owners can decide cross-tree connections';
  end if;

  select * into tc
  from public.tree_connections
  where id = p_connection_id
  for update;

  if not found then
    raise exception 'Connection not found';
  end if;

  if tc.source_tree_id <> p_tree_id and tc.target_tree_id <> p_tree_id then
    raise exception 'Connection does not belong to this tree';
  end if;

  is_source := (tc.source_tree_id = p_tree_id);
  other_tree := case when is_source then tc.target_tree_id else tc.source_tree_id end;
  owns_both := public.is_tree_owner(tc.source_tree_id) and public.is_tree_owner(tc.target_tree_id);

  if p_decision = 'approve' then
    -- Re-verify both individuals are strictly deceased before approving or linking
    select coalesce((data ->> 'deceased')::boolean, false) into src_deceased
      from public.people where tree_id = tc.source_tree_id and id = tc.source_person_id;
    select coalesce((data ->> 'deceased')::boolean, false) into tgt_deceased
      from public.people where tree_id = tc.target_tree_id and id = tc.target_person_id;

    if not coalesce(src_deceased, false) or not coalesce(tgt_deceased, false) then
      raise exception 'Cross-tree connections are strictly limited to deceased individuals';
    end if;

    if tc.status = 'linked' then
      new_status := 'linked';
    elsif owns_both then
      new_status := 'linked';
    elsif is_source then
      if tc.status = 'target_approved' then
        new_status := 'linked';
      else
        new_status := 'source_approved';
      end if;
    else
      if tc.status = 'source_approved' then
        new_status := 'linked';
      else
        new_status := 'target_approved';
      end if;
    end if;

    update public.tree_connections
       set status = new_status,
           source_decided_by = case when is_source or owns_both then uid else source_decided_by end,
           target_decided_by = case when (not is_source) or owns_both then uid else target_decided_by end,
           linked_at = case when new_status = 'linked' then now() else linked_at end,
           disconnected_at = null,
           disconnected_by = null,
           updated_at = now()
     where id = p_connection_id;

    if new_status = 'linked' then
      perform public.enqueue_connection_notifications(p_connection_id, other_tree, 'linked');
      insert into public.privacy_access_logs (tree_id, actor_user_id, action, details)
      values (
        p_tree_id,
        uid,
        'cross_tree_check',
        jsonb_build_object('event', 'connection_linked', 'connection_id', p_connection_id, 'other_tree_id', other_tree)
      );
    else
      perform public.enqueue_connection_notifications(p_connection_id, other_tree, 'consent_requested');
    end if;

  elsif p_decision = 'reject' then
    new_status := 'rejected';
    update public.tree_connections
       set status = new_status,
           source_decided_by = case when is_source then uid else source_decided_by end,
           target_decided_by = case when not is_source then uid else target_decided_by end,
           updated_at = now()
     where id = p_connection_id;

  else
    -- Reversible disconnect (any owner of either side can disconnect at any time)
    new_status := 'disconnected';
    update public.tree_connections
       set status = new_status,
           disconnected_at = now(),
           disconnected_by = uid,
           updated_at = now()
     where id = p_connection_id;

    if tc.status = 'linked' then
      perform public.enqueue_connection_notifications(p_connection_id, other_tree, 'disconnected');
      insert into public.privacy_access_logs (tree_id, actor_user_id, action, details)
      values (
        p_tree_id,
        uid,
        'cross_tree_check',
        jsonb_build_object('event', 'connection_disconnected', 'connection_id', p_connection_id, 'other_tree_id', other_tree)
      );
    end if;
  end if;

  insert into public.audit_logs (event_type, severity, actor_user_id, tree_id, target_id, metadata)
  values (
    'tree_connection.' || p_decision,
    'info',
    uid,
    p_tree_id,
    p_connection_id::text,
    jsonb_build_object('new_status', new_status, 'other_tree_id', other_tree)
  );

  return jsonb_build_object('id', p_connection_id, 'status', new_status);
end $$;

revoke execute on function public.decide_tree_connection(uuid, uuid, text) from public, anon;
grant execute on function public.decide_tree_connection(uuid, uuid, text) to authenticated;

-- ---------- 7. Client RPC: get_linked_tree_branches (deceased-only) ---

create or replace function public.get_linked_tree_branches(
  p_tree_id uuid
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  links_json jsonb;
  branches_json jsonb;
begin
  if not public.can_read_tree(p_tree_id) then
    raise exception 'Access denied to tree';
  end if;

  with active_links as (
    select
      tc.id as connection_id,
      case when tc.source_tree_id = p_tree_id then tc.source_person_id else tc.target_person_id end as local_person_id,
      case when tc.source_tree_id = p_tree_id then tc.target_tree_id else tc.source_tree_id end as remote_tree_id,
      case when tc.source_tree_id = p_tree_id then tc.target_person_id else tc.source_person_id end as remote_person_id,
      case when tc.source_tree_id = p_tree_id then tt.name else st.name end as remote_tree_name
    from public.tree_connections tc
    join public.trees st on st.id = tc.source_tree_id
    join public.trees tt on tt.id = tc.target_tree_id
    where tc.status = 'linked'
      and (tc.source_tree_id = p_tree_id or tc.target_tree_id = p_tree_id)
      and st.suspended_at is null
      and tt.suspended_at is null
  )
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'connection_id', al.connection_id,
      'local_person_id', al.local_person_id,
      'remote_tree_id', al.remote_tree_id,
      'remote_tree_name', al.remote_tree_name,
      'remote_person_id', al.remote_person_id
    )), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'connection_id', al.connection_id,
      'local_person_id', al.local_person_id,
      'remote_tree_id', al.remote_tree_id,
      'remote_tree_name', al.remote_tree_name,
      'remote_person_id', al.remote_person_id,
      -- STRICT DECEASED-ONLY FILTER + strip fromSource documents
      'people', coalesce((
        select jsonb_object_agg(
          p.id,
          case
            when p.data ? 'documents' then
              jsonb_set(
                p.data,
                '{documents}',
                coalesce((
                  select jsonb_agg(doc)
                  from jsonb_array_elements(p.data -> 'documents') doc
                  where not coalesce((doc ->> 'fromSource')::boolean, false)
                ), '[]'::jsonb)
              )
            else p.data
          end
        )
        from public.people p
        where p.tree_id = al.remote_tree_id
          and coalesce((p.data ->> 'deceased')::boolean, false) = true
      ), '{}'::jsonb),
      -- Only unions referencing at least one deceased person; filter partners & children to deceased-only
      'unions', coalesce((
        select jsonb_object_agg(
          u.id,
          jsonb_set(
            jsonb_set(
              u.data,
              '{partners}',
              coalesce((
                select jsonb_agg(pid)
                from jsonb_array_elements_text(coalesce(u.data -> 'partners', '[]'::jsonb)) pid
                where exists (
                  select 1 from public.people dp
                  where dp.tree_id = al.remote_tree_id and dp.id = pid
                    and coalesce((dp.data ->> 'deceased')::boolean, false) = true
                )
              ), '[]'::jsonb)
            ),
            '{children}',
            coalesce((
              select jsonb_agg(cid)
              from jsonb_array_elements_text(coalesce(u.data -> 'children', '[]'::jsonb)) cid
              where exists (
                select 1 from public.people dc
                where dc.tree_id = al.remote_tree_id and dc.id = cid
                  and coalesce((dc.data ->> 'deceased')::boolean, false) = true
              )
            ), '[]'::jsonb)
          )
        )
        from public.unions u
        where u.tree_id = al.remote_tree_id
      ), '{}'::jsonb)
    )), '[]'::jsonb)
  into links_json, branches_json
  from active_links al;

  return jsonb_build_object('links', coalesce(links_json, '[]'::jsonb), 'branches', coalesce(branches_json, '[]'::jsonb));
end $$;

revoke execute on function public.get_linked_tree_branches(uuid) from public, anon;
grant execute on function public.get_linked_tree_branches(uuid) to authenticated;

-- ---------- 8. Service-role RPCs for nightly connection-finder job ----

create or replace function public.list_deceased_for_matching(
  p_limit int default 5000
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  return coalesce((
    select jsonb_agg(item)
    from (
      select jsonb_build_object(
        'tree_id', p.tree_id,
        'tree_name', t.name,
        'person_id', p.id,
        'firstName', coalesce(p.data ->> 'firstName', ''),
        'lastName', coalesce(p.data ->> 'lastName', ''),
        'firstNameHe', p.data ->> 'firstNameHe',
        'lastNameHe', p.data ->> 'lastNameHe',
        'marriedName', p.data ->> 'marriedName',
        'marriedNameHe', p.data ->> 'marriedNameHe',
        'nativeLang', p.data ->> 'nativeLang',
        'sex', coalesce(p.data ->> 'sex', 'U'),
        'deceased', true,
        'birthDate', p.data -> 'birth' ->> 'date',
        'birthPlace', p.data -> 'birth' ->> 'place',
        'deathDate', p.data -> 'death' ->> 'date',
        'deathPlace', p.data -> 'death' ->> 'place',
        'spouses', coalesce((
          select jsonb_agg(distinct trim(coalesce(sp.data ->> 'firstName', '') || ' ' || coalesce(sp.data ->> 'lastName', '')))
          from public.unions u
          join public.people sp
            on sp.tree_id = p.tree_id
           and sp.id <> p.id
           and sp.id = any(array(select jsonb_array_elements_text(coalesce(u.data -> 'partners', '[]'::jsonb))))
           and coalesce((sp.data ->> 'deceased')::boolean, false) = true
          where u.tree_id = p.tree_id
            and coalesce(u.data -> 'partners', '[]'::jsonb) ? p.id
        ), '[]'::jsonb),
        'children', coalesce((
          select jsonb_agg(distinct trim(coalesce(ch.data ->> 'firstName', '') || ' ' || coalesce(ch.data ->> 'lastName', '')))
          from public.unions u
          join public.people ch
            on ch.tree_id = p.tree_id
           and ch.id = any(array(select jsonb_array_elements_text(coalesce(u.data -> 'children', '[]'::jsonb))))
           and coalesce((ch.data ->> 'deceased')::boolean, false) = true
          where u.tree_id = p.tree_id
            and coalesce(u.data -> 'partners', '[]'::jsonb) ? p.id
        ), '[]'::jsonb),
        'parents', coalesce((
          select jsonb_agg(distinct trim(coalesce(pr.data ->> 'firstName', '') || ' ' || coalesce(pr.data ->> 'lastName', '')))
          from public.unions u
          join public.people pr
            on pr.tree_id = p.tree_id
           and pr.id = any(array(select jsonb_array_elements_text(coalesce(u.data -> 'partners', '[]'::jsonb))))
           and coalesce((pr.data ->> 'deceased')::boolean, false) = true
          where u.tree_id = p.tree_id
            and coalesce(u.data -> 'children', '[]'::jsonb) ? p.id
        ), '[]'::jsonb)
      ) as item
      from public.people p
      join public.trees t on t.id = p.tree_id
      where coalesce((p.data ->> 'deceased')::boolean, false) = true
        and t.suspended_at is null
      order by p.tree_id, p.id
      limit greatest(1, least(coalesce(p_limit, 5000), 20000))
    ) sub
  ), '[]'::jsonb);
end $$;

create or replace function public.upsert_connection_candidate(
  p_source_tree_id uuid,
  p_source_person_id text,
  p_target_tree_id uuid,
  p_target_person_id text,
  p_match_score numeric,
  p_match_details jsonb,
  p_ai_verified boolean default false,
  p_ai_verdict jsonb default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  canon_src_tree uuid;
  canon_src_person text;
  canon_tgt_tree uuid;
  canon_tgt_person text;
  existing_id uuid;
  existing_status text;
  src_deceased boolean;
  tgt_deceased boolean;
  out_id uuid;
begin
  if p_source_tree_id = p_target_tree_id then
    raise exception 'Cannot connect a tree to itself';
  end if;

  -- Canonical ordering so (A, B) and (B, A) never create duplicate rows
  if p_source_tree_id::text < p_target_tree_id::text then
    canon_src_tree := p_source_tree_id;
    canon_src_person := p_source_person_id;
    canon_tgt_tree := p_target_tree_id;
    canon_tgt_person := p_target_person_id;
  else
    canon_src_tree := p_target_tree_id;
    canon_src_person := p_target_person_id;
    canon_tgt_tree := p_source_tree_id;
    canon_tgt_person := p_source_person_id;
  end if;

  -- Strict deceased-only check
  select coalesce((data ->> 'deceased')::boolean, false) into src_deceased
    from public.people where tree_id = canon_src_tree and id = canon_src_person;
  select coalesce((data ->> 'deceased')::boolean, false) into tgt_deceased
    from public.people where tree_id = canon_tgt_tree and id = canon_tgt_person;

  if not coalesce(src_deceased, false) or not coalesce(tgt_deceased, false) then
    raise exception 'Only deceased individuals may be matched across trees';
  end if;

  select id, status into existing_id, existing_status
  from public.tree_connections
  where source_tree_id = canon_src_tree
    and source_person_id = canon_src_person
    and target_tree_id = canon_tgt_tree
    and target_person_id = canon_tgt_person;

  if existing_id is not null then
    -- Never overwrite user decisions (approved, linked, rejected, disconnected)
    if existing_status = 'suggested' then
      update public.tree_connections
         set match_score = p_match_score,
             match_details = p_match_details,
             ai_verified = coalesce(p_ai_verified, ai_verified),
             ai_verdict = coalesce(p_ai_verdict, ai_verdict),
             last_scanned_at = now(),
             updated_at = now()
       where id = existing_id;
    else
      update public.tree_connections
         set last_scanned_at = now()
       where id = existing_id;
    end if;
    return existing_id;
  end if;

  insert into public.tree_connections (
    source_tree_id,
    source_person_id,
    target_tree_id,
    target_person_id,
    match_score,
    match_details,
    status,
    ai_verified,
    ai_verdict,
    last_scanned_at
  )
  values (
    canon_src_tree,
    canon_src_person,
    canon_tgt_tree,
    canon_tgt_person,
    p_match_score,
    p_match_details,
    'suggested',
    coalesce(p_ai_verified, false),
    p_ai_verdict,
    now()
  )
  returning id into out_id;

  -- Queue email notifications for both tree owners (respecting notification_prefs)
  perform public.enqueue_connection_notifications(out_id, canon_src_tree, 'new_match');
  perform public.enqueue_connection_notifications(out_id, canon_tgt_tree, 'new_match');

  return out_id;
end $$;

create or replace function public.claim_pending_connection_notifications(
  p_limit int default 50
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', cn.id,
      'connection_id', cn.connection_id,
      'recipient_user_id', cn.recipient_user_id,
      'recipient_email', cn.recipient_email,
      'tree_id', cn.tree_id,
      'tree_name', t.name,
      'kind', cn.kind,
      'match_score', tc.match_score,
      'created_at', cn.created_at
    ))
    from (
      select *
      from public.connection_notifications
      where status = 'queued'
      order by created_at asc
      limit greatest(1, least(coalesce(p_limit, 50), 200))
    ) cn
    join public.trees t on t.id = cn.tree_id
    join public.tree_connections tc on tc.id = cn.connection_id
  ), '[]'::jsonb);
end $$;

create or replace function public.mark_connection_notification(
  p_id uuid,
  p_status text,
  p_error text default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_status not in ('sent', 'skipped', 'failed') then
    raise exception 'Invalid notification status: %', p_status;
  end if;

  update public.connection_notifications
     set status = p_status,
         error_message = p_error,
         sent_at = case when p_status = 'sent' then now() else sent_at end
   where id = p_id;
end $$;

-- Service-role only: revoke from public, anon, authenticated
revoke execute on function public.list_deceased_for_matching(int) from public, anon, authenticated;
revoke execute on function public.upsert_connection_candidate(uuid, text, uuid, text, numeric, jsonb, boolean, jsonb) from public, anon, authenticated;
revoke execute on function public.claim_pending_connection_notifications(int) from public, anon, authenticated;
revoke execute on function public.mark_connection_notification(uuid, text, text) from public, anon, authenticated;
