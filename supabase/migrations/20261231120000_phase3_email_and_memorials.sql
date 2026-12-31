-- =====================================================================
-- Issue #30: Phase 3 — Transactional Email Notifications & Optional
-- Public Memorial Pages (Deceased Individuals Only)
--
-- 1. `public.memorial_pages` + strict deceased-only RPCs (`publish_memorial_page`,
--    `unpublish_memorial_page`, `list_tree_memorials`, `get_public_memorial`).
--    Living individuals can NEVER be published or returned as relatives.
-- 2. `public.email_delivery_logs` (non-PII operational delivery telemetry)
--    + `service_role`-only `get_research_notification_target` and
--    `record_email_delivery` RPCs for reliable transactional email delivery.
-- =====================================================================

-- ---------- 1. Optional Public Memorial Pages (Deceased Only) ----------

create table if not exists public.memorial_pages (
  tree_id uuid not null references public.trees(id) on delete cascade,
  person_id text not null,
  tribute text check (tribute is null or char_length(tribute) <= 1000),
  published_by uuid references auth.users(id) on delete set null,
  published_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tree_id, person_id)
);

create index if not exists idx_memorial_pages_person
  on public.memorial_pages (person_id);

alter table public.memorial_pages enable row level security;

drop policy if exists "tree members read memorial_pages" on public.memorial_pages;
create policy "tree members read memorial_pages" on public.memorial_pages
  for select to authenticated
  using (public.can_read_tree(tree_id));

-- Clean up memorial row automatically when the underlying person is deleted.
create or replace function public.cleanup_deleted_person_memorial() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from public.memorial_pages
   where tree_id = old.tree_id and person_id = old.id;
  return old;
end $$;

drop trigger if exists trg_cleanup_deleted_person_memorial on public.people;
create trigger trg_cleanup_deleted_person_memorial
  after delete on public.people
  for each row execute function public.cleanup_deleted_person_memorial();

-- Publish (or update tribute of) a public memorial page for a DECEASED person.
create or replace function public.publish_memorial_page(
  p_tree_id uuid,
  p_person_id text,
  p_tribute text default null
) returns public.memorial_pages
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  p_data jsonb;
  clean_tribute text := nullif(btrim(coalesce(p_tribute, '')), '');
  row_out public.memorial_pages;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.can_edit_tree(p_tree_id) then
    raise exception 'Editor or owner permissions required to publish a memorial page';
  end if;
  if clean_tribute is not null and char_length(clean_tribute) > 1000 then
    raise exception 'Memorial tribute must be 1000 characters or fewer';
  end if;

  select data into p_data
    from public.people
   where tree_id = p_tree_id and id = p_person_id;

  if p_data is null then
    raise exception 'Person not found in tree';
  end if;

  -- IRON PRIVACY GUARDRAIL: living individuals may NEVER have public memorial pages.
  if not coalesce((p_data ->> 'deceased')::boolean, false) then
    raise exception 'Memorial pages can only be published for deceased individuals';
  end if;

  insert into public.memorial_pages (tree_id, person_id, tribute, published_by, published_at, updated_at)
  values (p_tree_id, p_person_id, clean_tribute, uid, now(), now())
  on conflict (tree_id, person_id) do update
    set tribute = excluded.tribute,
        published_by = excluded.published_by,
        updated_at = now()
  returning * into row_out;

  perform public.record_audit_event(
    'memorial.published',
    'info',
    p_tree_id,
    p_person_id,
    jsonb_build_object('has_tribute', clean_tribute is not null)
  );

  return row_out;
end $$;

-- Unpublish a public memorial page immediately.
create or replace function public.unpublish_memorial_page(
  p_tree_id uuid,
  p_person_id text
) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  deleted_count int := 0;
begin
  if not public.can_edit_tree(p_tree_id) then
    raise exception 'Editor or owner permissions required to unpublish a memorial page';
  end if;

  delete from public.memorial_pages
   where tree_id = p_tree_id and person_id = p_person_id;
  get diagnostics deleted_count = row_count;

  if deleted_count > 0 then
    perform public.record_audit_event(
      'memorial.unpublished',
      'info',
      p_tree_id,
      p_person_id,
      '{}'::jsonb
    );
  end if;

  return deleted_count > 0;
end $$;

-- List published memorial pages for members of a tree (strictly deceased only).
create or replace function public.list_tree_memorials(
  p_tree_id uuid
) returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when public.can_read_tree(p_tree_id) then coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'tree_id', mp.tree_id,
          'person_id', mp.person_id,
          'tribute', mp.tribute,
          'published_at', mp.published_at,
          'updated_at', mp.updated_at
        )
        order by mp.published_at desc
      )
      from public.memorial_pages mp
      join public.people p on p.tree_id = mp.tree_id and p.id = mp.person_id
      where mp.tree_id = p_tree_id
        and coalesce((p.data ->> 'deceased')::boolean, false) = true
    ), '[]'::jsonb)
    else '[]'::jsonb
  end
$$;

-- Helper: summarize a DECEASED relative for public memorial pages (returns NULL if living).
create or replace function public.memorial_relative_summary(
  p_tree_id uuid,
  p_person_id text,
  p_data jsonb
) returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when coalesce((p_data ->> 'deceased')::boolean, false) = true then
      jsonb_strip_nulls(jsonb_build_object(
        'id', p_person_id,
        'firstName', coalesce(p_data ->> 'firstName', ''),
        'lastName', coalesce(p_data ->> 'lastName', ''),
        'firstNameHe', p_data ->> 'firstNameHe',
        'lastNameHe', p_data ->> 'lastNameHe',
        'nativeLang', p_data ->> 'nativeLang',
        'sex', coalesce(p_data ->> 'sex', 'U'),
        'birthYear', substring(coalesce(p_data -> 'birth' ->> 'date', '') from '(1[0-9]{3}|20[0-2][0-9])'),
        'deathYear', substring(coalesce(p_data -> 'death' ->> 'date', '') from '(1[0-9]{3}|20[0-2][0-9])'),
        'hasMemorial', exists (
          select 1 from public.memorial_pages mp
          where mp.tree_id = p_tree_id and mp.person_id = p_person_id
        )
      ))
    else null
  end
$$;

-- Public memorial reader (anon + authenticated).
-- Enforces strictly:
--   1. Explicit memorial_pages row exists.
--   2. Tree is not suspended.
--   3. Subject is STILL deceased (`data->>'deceased' = 'true'`).
--   4. Documents exclude `fromSource: true` copies (which may mention living relatives).
--   5. Related parents, spouses, and children are strictly filtered to DECEASED ONLY;
--      living relatives are never returned (zero names, zero dates, zero counts).
create or replace function public.get_public_memorial(
  p_tree_id uuid,
  p_person_id text
) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_tree_name text;
  v_tribute text;
  v_published_at timestamptz;
  v_data jsonb;
  v_docs jsonb;
  v_parents jsonb;
  v_spouses jsonb;
  v_children jsonb;
begin
  select t.name, mp.tribute, mp.published_at, p.data
    into v_tree_name, v_tribute, v_published_at, v_data
    from public.memorial_pages mp
    join public.trees t on t.id = mp.tree_id
    join public.people p on p.tree_id = mp.tree_id and p.id = mp.person_id
   where mp.tree_id = p_tree_id
     and mp.person_id = p_person_id
     and t.suspended_at is null
     and coalesce((p.data ->> 'deceased')::boolean, false) = true
   limit 1;

  if v_data is null then
    return jsonb_build_object('found', false);
  end if;

  select coalesce(jsonb_agg(d), '[]'::jsonb)
    into v_docs
    from jsonb_array_elements(coalesce(v_data -> 'documents', '[]'::jsonb)) d
   where not coalesce((d ->> 'fromSource')::boolean, false);

  -- Strictly deceased parents
  select coalesce(jsonb_agg(summary), '[]'::jsonb)
    into v_parents
    from (
      select distinct on (rel.id)
             public.memorial_relative_summary(p_tree_id, rel.id, rel.data) as summary
        from public.unions u
        cross join lateral jsonb_array_elements_text(coalesce(u.data -> 'partners', '[]'::jsonb)) as pid(val)
        join public.people rel on rel.tree_id = p_tree_id and rel.id = pid.val
       where u.tree_id = p_tree_id
         and coalesce(u.data -> 'children', '[]'::jsonb) ? p_person_id
         and rel.id <> p_person_id
         and coalesce((rel.data ->> 'deceased')::boolean, false) = true
    ) s
   where summary is not null;

  -- Strictly deceased spouses/partners
  select coalesce(jsonb_agg(summary), '[]'::jsonb)
    into v_spouses
    from (
      select distinct on (rel.id)
             public.memorial_relative_summary(p_tree_id, rel.id, rel.data) as summary
        from public.unions u
        cross join lateral jsonb_array_elements_text(coalesce(u.data -> 'partners', '[]'::jsonb)) as pid(val)
        join public.people rel on rel.tree_id = p_tree_id and rel.id = pid.val
       where u.tree_id = p_tree_id
         and coalesce(u.data -> 'partners', '[]'::jsonb) ? p_person_id
         and rel.id <> p_person_id
         and coalesce((rel.data ->> 'deceased')::boolean, false) = true
    ) s
   where summary is not null;

  -- Strictly deceased children
  select coalesce(jsonb_agg(summary), '[]'::jsonb)
    into v_children
    from (
      select distinct on (rel.id)
             public.memorial_relative_summary(p_tree_id, rel.id, rel.data) as summary
        from public.unions u
        cross join lateral jsonb_array_elements_text(coalesce(u.data -> 'children', '[]'::jsonb)) as cid(val)
        join public.people rel on rel.tree_id = p_tree_id and rel.id = cid.val
       where u.tree_id = p_tree_id
         and coalesce(u.data -> 'partners', '[]'::jsonb) ? p_person_id
         and rel.id <> p_person_id
         and coalesce((rel.data ->> 'deceased')::boolean, false) = true
    ) s
   where summary is not null;

  return jsonb_build_object(
    'found', true,
    'treeId', p_tree_id,
    'treeName', v_tree_name,
    'personId', p_person_id,
    'tribute', v_tribute,
    'publishedAt', v_published_at,
    'person', jsonb_strip_nulls(jsonb_build_object(
      'id', p_person_id,
      'firstName', coalesce(v_data ->> 'firstName', ''),
      'lastName', coalesce(v_data ->> 'lastName', ''),
      'firstNameHe', v_data ->> 'firstNameHe',
      'lastNameHe', v_data ->> 'lastNameHe',
      'middleName', v_data ->> 'middleName',
      'middleNameHe', v_data ->> 'middleNameHe',
      'nickname', v_data ->> 'nickname',
      'nicknameHe', v_data ->> 'nicknameHe',
      'marriedName', v_data ->> 'marriedName',
      'marriedNameHe', v_data ->> 'marriedNameHe',
      'nativeLang', v_data ->> 'nativeLang',
      'sex', coalesce(v_data ->> 'sex', 'U'),
      'deceased', true,
      'photo', v_data ->> 'photo',
      'birth', v_data -> 'birth',
      'death', v_data -> 'death',
      'burial', v_data -> 'burial',
      'bio', v_data ->> 'bio',
      'facts', coalesce(v_data -> 'facts', '[]'::jsonb),
      'documents', v_docs
    )),
    'deceasedParents', v_parents,
    'deceasedSpouses', v_spouses,
    'deceasedChildren', v_children
  );
end $$;

revoke execute on function public.publish_memorial_page(uuid, text, text) from public, anon;
grant execute on function public.publish_memorial_page(uuid, text, text) to authenticated;

revoke execute on function public.unpublish_memorial_page(uuid, text) from public, anon;
grant execute on function public.unpublish_memorial_page(uuid, text) to authenticated;

revoke execute on function public.list_tree_memorials(uuid) from public, anon;
grant execute on function public.list_tree_memorials(uuid) to authenticated;

revoke execute on function public.memorial_relative_summary(uuid, text, jsonb) from public, anon, authenticated;

revoke execute on function public.get_public_memorial(uuid, text) from public;
grant execute on function public.get_public_memorial(uuid, text) to anon, authenticated;

-- ---------- 2. Transactional Email Delivery Logs & Research Target ----

create table if not exists public.email_delivery_logs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('research_completed', 'connection_match', 'magic_link', 'other')),
  recipient_user_id uuid references auth.users(id) on delete set null,
  tree_id uuid references public.trees(id) on delete set null,
  ref_id text,
  status text not null check (status in ('sent', 'skipped', 'failed')),
  provider text not null default 'resend',
  error_message text,
  created_at timestamptz not null default now()
);

create index if not exists idx_email_delivery_logs_created
  on public.email_delivery_logs (created_at desc);

create index if not exists idx_email_delivery_logs_kind_status
  on public.email_delivery_logs (kind, status);

alter table public.email_delivery_logs enable row level security;

drop policy if exists "system admins read email_delivery_logs" on public.email_delivery_logs;
create policy "system admins read email_delivery_logs" on public.email_delivery_logs
  for select to authenticated
  using (public.is_system_admin());

-- Service-role RPC: resolve recipient email + opt-in preference for a completed research run.
create or replace function public.get_research_notification_target(
  p_run_id uuid
) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_build_object(
      'found', true,
      'should_notify', (
        p.email is not null
        and btrim(p.email) <> ''
        and p.suspended_at is null
        and t.suspended_at is null
        and public.should_notify_user(r.created_by, 'research_completed')
      ),
      'recipient_user_id', r.created_by,
      'recipient_email', p.email,
      'display_name', p.display_name,
      'preferred_lang', coalesce(p.preferred_lang, 'en'),
      'tree_id', r.tree_id,
      'tree_name', t.name,
      'provider', r.provider,
      'scope', r.scope
    )
    from public.research_runs r
    join public.profiles p on p.user_id = r.created_by
    join public.trees t on t.id = r.tree_id
    where r.id = p_run_id
    limit 1
  ), jsonb_build_object('found', false, 'should_notify', false))
$$;

-- Service-role RPC: record non-PII email delivery outcome for operator observability.
create or replace function public.record_email_delivery(
  p_kind text,
  p_recipient_user_id uuid,
  p_tree_id uuid,
  p_ref_id text,
  p_status text,
  p_error text default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.email_delivery_logs (
    kind, recipient_user_id, tree_id, ref_id, status, error_message
  ) values (
    p_kind, p_recipient_user_id, p_tree_id, p_ref_id, p_status, left(p_error, 300)
  );
end $$;

revoke execute on function public.get_research_notification_target(uuid) from public, anon, authenticated;
revoke execute on function public.record_email_delivery(text, uuid, uuid, text, text, text) from public, anon, authenticated;
