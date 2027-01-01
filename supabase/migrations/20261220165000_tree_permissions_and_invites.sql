-- =====================================================================
-- Issue #24: 3-role tree permissions (Viewer / Editor / Owner),
-- shareable invite link RPCs, and public-trees-only default.
-- =====================================================================

-- ---------- 1. Public-trees-only default for Phase 1 ------------------
-- All newly created trees default to 'public' (deceased ancestors visible;
-- living individuals remain strictly hidden from non-members via guest_tree).

alter table public.trees
  alter column visibility set default 'public';

-- ---------- 2. Update per-tree RLS for 3-role model -------------------
-- Viewer (can_read_tree): read-only access to the whole tree (including living).
-- Editor (can_edit_tree): edits people/unions directly, approves suggestions,
--                         and manages findings/Storage within their tree.
-- Owner  (is_tree_owner): manages tree_members, tree_invites, and tree settings/deletion.

-- people
drop policy if exists "admins write people" on public.people;
create policy "editors write people" on public.people
  for all to authenticated
  using (public.can_edit_tree(tree_id))
  with check (public.can_edit_tree(tree_id));

-- unions
drop policy if exists "admins write unions" on public.unions;
create policy "editors write unions" on public.unions
  for all to authenticated
  using (public.can_edit_tree(tree_id))
  with check (public.can_edit_tree(tree_id));

-- suggestions (any editor or owner in the tree can review and approve suggestions)
drop policy if exists "read own suggestions or admin" on public.suggestions;
drop policy if exists "admins decide suggestions" on public.suggestions;
drop policy if exists "admins delete suggestions" on public.suggestions;

create policy "read own suggestions or editor" on public.suggestions
  for select to authenticated
  using (
    (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
    or public.can_edit_tree(tree_id)
  );

create policy "editors decide suggestions" on public.suggestions
  for update to authenticated
  using (public.can_edit_tree(tree_id))
  with check (public.can_edit_tree(tree_id));

create policy "editors delete suggestions" on public.suggestions
  for delete to authenticated
  using (public.can_edit_tree(tree_id));

-- findings & finding_decisions (editors and owners can review research findings)
drop policy if exists "admins findings" on public.findings;
create policy "editors findings" on public.findings
  for all to authenticated
  using (public.can_edit_tree(tree_id))
  with check (public.can_edit_tree(tree_id));

drop policy if exists "admins finding decisions" on public.finding_decisions;
create policy "editors finding decisions" on public.finding_decisions
  for all to authenticated
  using (public.can_edit_tree(tree_id))
  with check (public.can_edit_tree(tree_id));

-- ---------- 3. Tree member listing & invite link RPCs -----------------

-- List members of a tree with profile display details.
-- Only tree members may call; email is returned only to tree owners or for the caller's own row.
create or replace function public.list_tree_members(p_tree_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select case
    when public.can_read_tree(p_tree_id) then coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'user_id', tm.user_id,
          'role', tm.role,
          'person_id', tm.person_id,
          'joined_at', tm.joined_at,
          'display_name', p.display_name,
          'avatar_url', p.avatar_url,
          'email', case
            when public.is_tree_owner(p_tree_id) or tm.user_id = (select auth.uid()) then p.email
            else null
          end
        )
        order by
          case tm.role when 'owner' then 0 when 'editor' then 1 else 2 end,
          tm.joined_at asc
      )
      from public.tree_members tm
      left join public.profiles p on p.user_id = tm.user_id
      where tm.tree_id = p_tree_id
    ), '[]'::jsonb)
    else '[]'::jsonb
  end
$$;

-- Safe public preview of a shareable invite link (zero living-person details leaked).
create or replace function public.get_invite_preview(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((
    select jsonb_build_object(
      'valid', true,
      'tree_id', t.id,
      'tree_name', t.name,
      'role', ti.role,
      'person_count', (select count(*)::int from public.people pe where pe.tree_id = t.id),
      'inviter_name', inv_p.display_name
    )
    from public.tree_invites ti
    join public.trees t on t.id = ti.tree_id
    left join public.profiles inv_p on inv_p.user_id = ti.created_by
    where ti.code = btrim(p_code)
      and ti.revoked_at is null
      and (ti.expires_at is null or ti.expires_at > now())
      and (ti.max_uses is null or ti.uses_count < ti.max_uses)
    limit 1
  ), jsonb_build_object('valid', false))
$$;

-- Redeem a shareable invite link for the currently signed-in user.
create or replace function public.accept_tree_invite(p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  inv public.tree_invites;
  t_name text;
  user_email text;
  existing_role text;
  final_role text;
begin
  if uid is null then
    raise exception 'Authentication required to accept an invite';
  end if;

  select * into inv
    from public.tree_invites
   where code = btrim(p_code)
     and revoked_at is null
     and (expires_at is null or expires_at > now())
     and (max_uses is null or uses_count < max_uses)
   for update;

  if not found then
    raise exception 'Invite link is invalid, expired, or revoked';
  end if;

  if inv.email is not null then
    select lower(btrim(email)) into user_email from public.profiles where user_id = uid;
    if user_email is distinct from inv.email then
      raise exception 'This invite is restricted to a different email address';
    end if;
  end if;

  select role into existing_role
    from public.tree_members
   where tree_id = inv.tree_id and user_id = uid;

  -- Never downgrade an existing higher role in the same tree.
  final_role := case
    when existing_role = 'owner' or inv.role = 'owner' then 'owner'
    when existing_role = 'editor' or inv.role = 'editor' then 'editor'
    else 'viewer'
  end;

  insert into public.tree_members (tree_id, user_id, role, person_id)
  values (inv.tree_id, uid, final_role, inv.person_id)
  on conflict (tree_id, user_id) do update
    set role = excluded.role,
        person_id = coalesce(public.tree_members.person_id, excluded.person_id);

  update public.tree_invites
     set uses_count = uses_count + 1
   where id = inv.id;

  -- Mark profile registered so invited users land directly in the tree.
  update public.profiles
     set registered_at = coalesce(registered_at, now())
   where user_id = uid;

  select name into t_name from public.trees where id = inv.tree_id;

  return jsonb_build_object(
    'tree_id', inv.tree_id,
    'tree_name', t_name,
    'role', final_role
  );
end $$;

revoke execute on function public.list_tree_members(uuid) from public, anon;
grant execute on function public.list_tree_members(uuid) to authenticated;

revoke execute on function public.get_invite_preview(text) from public;
grant execute on function public.get_invite_preview(text) to anon, authenticated;

revoke execute on function public.accept_tree_invite(text) from public, anon;
grant execute on function public.accept_tree_invite(text) to authenticated;
