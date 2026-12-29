-- =====================================================================
-- Issue #86: AI File Upload & Smart Proposal Assistant
--
-- Adds:
--   1. `text/plain` support in `public.platform_quotas.allowed_mime_types`
--   2. Private `upload_staging` Storage bucket with strict per-tree +
--      per-user `storage.objects` RLS policies
--   3. Private `file_upload_sessions`, `staged_upload_files`, and
--      `file_upload_proposals` tables with strict `tree_id` + `auth.uid()`
--      RLS policies (propose-only: never modifies tree data directly)
--   4. Quota-enforced staging RPC (`check_staging_upload_quota`),
--      session creation (`create_file_upload_session`), member suggestion
--      conversion (`submit_file_proposals_as_suggestion`), immediate
--      discard/purge (`discard_file_upload_session`), and expired staging
--      sweeper (`purge_expired_upload_staging`)
-- =====================================================================

-- ---------- 1. Allow plain text uploads in platform_quotas ------------

update public.platform_quotas
   set allowed_mime_types = array_append(allowed_mime_types, 'text/plain')
 where id = 1
   and not ('text/plain' = any(allowed_mime_types));

-- ---------- 2. Private upload_staging Storage bucket & RLS ------------

insert into storage.buckets (id, name, public)
values ('upload_staging', 'upload_staging', false)
on conflict (id) do update set public = false;

-- Extract the uploading user's UUID from staging path:
--   trees/<tree_id>/<user_id>/<session_id>/<file_uuid>.<ext>
create or replace function public.storage_staging_owner(object_name text) returns uuid
language plpgsql immutable set search_path = public as $$
declare
  m text[];
begin
  m := regexp_match(
    coalesce(object_name, ''),
    '^trees/[0-9a-fA-F-]{36}/([0-9a-fA-F-]{36})/'
  );
  if m is not null and array_length(m, 1) >= 1 then
    return m[1]::uuid;
  end if;
  return null;
exception when invalid_text_representation then
  return null;
end $$;

revoke execute on function public.storage_staging_owner(text) from public, anon;
grant execute on function public.storage_staging_owner(text) to authenticated;

drop policy if exists "members select own staged uploads" on storage.objects;
drop policy if exists "members insert own staged uploads" on storage.objects;
drop policy if exists "members delete own staged uploads" on storage.objects;

create policy "members select own staged uploads" on storage.objects
  for select to authenticated
  using (
    bucket_id = 'upload_staging'
    and public.storage_staging_owner(name) = (select auth.uid())
    and public.can_read_tree(public.storage_tree_id(name))
  );

create policy "members insert own staged uploads" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'upload_staging'
    and public.storage_staging_owner(name) = (select auth.uid())
    and public.can_read_tree(public.storage_tree_id(name))
  );

create policy "members delete own staged uploads" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'upload_staging'
    and public.storage_staging_owner(name) = (select auth.uid())
    and public.can_read_tree(public.storage_tree_id(name))
  );

-- ---------- 3. Upload sessions, staged files & private proposals ------

create table if not exists public.file_upload_sessions (
  id uuid primary key default gen_random_uuid(),
  tree_id uuid not null references public.trees (id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  provider text not null check (provider in ('anthropic', 'openai', 'gemini')),
  model text,
  focus_person_id text,
  context_note text check (context_note is null or length(context_note) <= 1000),
  status text not null default 'uploading'
    check (status in ('uploading', 'analyzing', 'ready', 'completed', 'discarded', 'failed')),
  error_message text,
  expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_file_upload_sessions_tree_user
  on public.file_upload_sessions (tree_id, created_by, created_at desc);

create index if not exists idx_file_upload_sessions_expiry
  on public.file_upload_sessions (expires_at)
  where status not in ('completed', 'discarded');

create table if not exists public.staged_upload_files (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.file_upload_sessions (id) on delete cascade,
  tree_id uuid not null references public.trees (id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  storage_path text not null,
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  status text not null default 'staged'
    check (status in ('staged', 'analyzing', 'ready', 'committed', 'purged', 'failed')),
  progress_pct int not null default 0 check (progress_pct >= 0 and progress_pct <= 100),
  extracted_clues jsonb not null default '{}'::jsonb,
  error_message text,
  committed_public_url text,
  purged_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_staged_upload_files_session
  on public.staged_upload_files (session_id, created_at asc);

create index if not exists idx_staged_upload_files_tree_user
  on public.staged_upload_files (tree_id, created_by, status);

create table if not exists public.file_upload_proposals (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.file_upload_sessions (id) on delete cascade,
  file_id uuid not null references public.staged_upload_files (id) on delete cascade,
  tree_id uuid not null references public.trees (id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  proposal_kind text not null
    check (proposal_kind in ('attach_document', 'set_portrait', 'attach_multi', 'field_update', 'new_person')),
  target_person_ids text[] not null default '{}'::text[],
  confidence_score int not null default 50 check (confidence_score >= 0 and confidence_score <= 100),
  title text not null,
  reasoning text not null default '',
  payload jsonb not null default '{}'::jsonb,
  decision text not null default 'pending'
    check (decision in ('pending', 'accepted', 'skipped', 'applied', 'submitted')),
  suggestion_id uuid references public.suggestions (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_file_upload_proposals_session_file
  on public.file_upload_proposals (session_id, file_id, created_at asc);

create index if not exists idx_file_upload_proposals_tree_user
  on public.file_upload_proposals (tree_id, created_by, decision);

-- ---------- 4. Strict RLS (tree_id + auth.uid() isolation) ------------

revoke all on
  public.file_upload_sessions,
  public.staged_upload_files,
  public.file_upload_proposals
from public, anon;

grant select, insert, update, delete on
  public.file_upload_sessions,
  public.staged_upload_files,
  public.file_upload_proposals
to authenticated;

alter table public.file_upload_sessions enable row level security;
alter table public.staged_upload_files enable row level security;
alter table public.file_upload_proposals enable row level security;

-- file_upload_sessions
drop policy if exists "users manage own file_upload_sessions" on public.file_upload_sessions;
create policy "users manage own file_upload_sessions" on public.file_upload_sessions
  for all to authenticated
  using (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
  with check (created_by = (select auth.uid()) and public.can_read_tree(tree_id));

-- staged_upload_files
drop policy if exists "users manage own staged_upload_files" on public.staged_upload_files;
create policy "users manage own staged_upload_files" on public.staged_upload_files
  for all to authenticated
  using (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
  with check (created_by = (select auth.uid()) and public.can_read_tree(tree_id));

-- file_upload_proposals
drop policy if exists "users manage own file_upload_proposals" on public.file_upload_proposals;
create policy "users manage own file_upload_proposals" on public.file_upload_proposals
  for all to authenticated
  using (created_by = (select auth.uid()) and public.can_read_tree(tree_id))
  with check (created_by = (select auth.uid()) and public.can_read_tree(tree_id));

-- ---------- 5. RPCs for staging quota, sessions, suggestions & purge --

-- Enforce upload quotas, MIME allowlist, file size, and rate limits for
-- ANY authenticated tree member staging files for AI analysis.
create or replace function public.check_staging_upload_quota(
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
  if not public.can_read_tree(p_tree_id) then
    raise exception 'Not a member of this tree';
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
   where bucket_id in ('photos', 'upload_staging')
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

-- Create a private AI file analysis session after verifying membership,
-- connected BYOK Vault key, and per-user rate limit.
create or replace function public.create_file_upload_session(
  p_tree_id uuid,
  p_provider text,
  p_focus_person_id text default null,
  p_context_note text default null
) returns public.file_upload_sessions
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  row_out public.file_upload_sessions;
  clean_note text := nullif(left(btrim(coalesce(p_context_note, '')), 1000), '');
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;
  if not public.can_read_tree(p_tree_id) then
    raise exception 'Not a member of this tree';
  end if;
  if p_provider not in ('anthropic', 'openai', 'gemini') then
    raise exception 'Unsupported provider: %', p_provider;
  end if;

  perform public.check_rate_limit('user:' || uid::text, 'file_analysis', 20, 3600);

  if not exists (
    select 1 from public.user_api_keys k
    where k.user_id = uid
      and k.provider = p_provider
      and k.is_active = true
      and k.vault_secret_id is not null
  ) then
    raise exception 'No connected % API key found in Settings -> AI keys', p_provider;
  end if;

  insert into public.file_upload_sessions (
    tree_id, created_by, provider, focus_person_id, context_note, status
  )
  values (
    p_tree_id,
    uid,
    p_provider,
    nullif(btrim(coalesce(p_focus_person_id, '')), ''),
    clean_note,
    'uploading'
  )
  returning * into row_out;

  return row_out;
end $$;

-- Convert confirmed private file proposals into a standard tree suggestion
-- for editor/owner review (used by non-editor members).
create or replace function public.submit_file_proposals_as_suggestion(
  p_session_id uuid,
  p_proposal_ids uuid[],
  p_summary text,
  p_change jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  sess public.file_upload_sessions;
  sug_id uuid;
  clean_summary text := nullif(left(btrim(coalesce(p_summary, '')), 500), '');
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select * into sess
    from public.file_upload_sessions
   where id = p_session_id
     and created_by = uid
   for update;

  if not found then
    raise exception 'Upload session not found or permission denied';
  end if;
  if not public.can_read_tree(sess.tree_id) then
    raise exception 'Not a member of this tree';
  end if;
  if p_change is null or jsonb_typeof(p_change) <> 'object' then
    raise exception 'Invalid suggestion change payload';
  end if;

  insert into public.suggestions (tree_id, created_by, summary, change, status)
  values (
    sess.tree_id,
    uid,
    coalesce(clean_summary, 'AI file upload proposals'),
    p_change,
    'pending'
  )
  returning id into sug_id;

  update public.file_upload_proposals
     set decision = 'submitted',
         suggestion_id = sug_id,
         updated_at = now()
   where session_id = p_session_id
     and created_by = uid
     and id = any(coalesce(p_proposal_ids, '{}'::uuid[]));

  update public.file_upload_sessions
     set status = 'completed',
         updated_at = now()
   where id = p_session_id;

  return jsonb_build_object(
    'suggestion_id', sug_id,
    'session_id', p_session_id
  );
end $$;

-- Discard a session and immediately purge all unaccepted staged files
-- from the private `upload_staging` bucket.
create or replace function public.discard_file_upload_session(
  p_session_id uuid
) returns jsonb
language plpgsql security definer set search_path = public, storage as $$
declare
  uid uuid := (select auth.uid());
  sess public.file_upload_sessions;
  removed_objects int := 0;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select * into sess
    from public.file_upload_sessions
   where id = p_session_id
     and created_by = uid
   for update;

  if not found then
    raise exception 'Upload session not found or permission denied';
  end if;

  delete from storage.objects o
   using public.staged_upload_files f
   where o.bucket_id = 'upload_staging'
     and o.name = f.storage_path
     and f.session_id = p_session_id
     and f.created_by = uid;
  get diagnostics removed_objects = row_count;

  update public.staged_upload_files
     set status = 'purged',
         purged_at = now(),
         updated_at = now()
   where session_id = p_session_id
     and created_by = uid
     and status <> 'committed';

  update public.file_upload_proposals
     set decision = 'skipped',
         updated_at = now()
   where session_id = p_session_id
     and created_by = uid
     and decision in ('pending', 'accepted');

  update public.file_upload_sessions
     set status = 'discarded',
         updated_at = now()
   where id = p_session_id;

  return jsonb_build_object(
    'session_id', p_session_id,
    'purged_objects', removed_objects
  );
end $$;

-- Background sweeper to auto-purge abandoned/expired staging files.
create or replace function public.purge_expired_upload_staging() returns jsonb
language plpgsql security definer set search_path = public, storage as $$
declare
  purged_objects int := 0;
  expired_sessions int := 0;
begin
  delete from storage.objects o
   using public.staged_upload_files f
   join public.file_upload_sessions s on s.id = f.session_id
   where o.bucket_id = 'upload_staging'
     and o.name = f.storage_path
     and s.expires_at < now()
     and f.status <> 'committed';
  get diagnostics purged_objects = row_count;

  update public.staged_upload_files f
     set status = 'purged',
         purged_at = now(),
         updated_at = now()
    from public.file_upload_sessions s
   where s.id = f.session_id
     and s.expires_at < now()
     and f.status not in ('committed', 'purged');

  update public.file_upload_sessions
     set status = 'discarded',
         updated_at = now()
   where expires_at < now()
     and status not in ('completed', 'discarded');
  get diagnostics expired_sessions = row_count;

  return jsonb_build_object(
    'expired_sessions', expired_sessions,
    'purged_objects', purged_objects
  );
end $$;

-- ---------- 6. Explicit Function Permissions --------------------------

revoke execute on function public.check_staging_upload_quota(uuid, bigint, text) from public, anon;
grant execute on function public.check_staging_upload_quota(uuid, bigint, text) to authenticated;

revoke execute on function public.create_file_upload_session(uuid, text, text, text) from public, anon;
grant execute on function public.create_file_upload_session(uuid, text, text, text) to authenticated;

revoke execute on function public.submit_file_proposals_as_suggestion(uuid, uuid[], text, jsonb) from public, anon;
grant execute on function public.submit_file_proposals_as_suggestion(uuid, uuid[], text, jsonb) to authenticated;

revoke execute on function public.discard_file_upload_session(uuid) from public, anon;
grant execute on function public.discard_file_upload_session(uuid) to authenticated;

revoke execute on function public.purge_expired_upload_staging() from public, anon, authenticated;
grant execute on function public.purge_expired_upload_staging() to service_role;
