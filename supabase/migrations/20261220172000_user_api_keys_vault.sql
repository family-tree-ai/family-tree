-- =====================================================================
-- Issue #25: Personal AI Research Keys (Anthropic, OpenAI, Gemini)
-- with server-side Supabase Vault encryption.
--
-- Security guarantees:
--   - Plaintext API keys are stored ONLY inside `vault.secrets` via
--     SECURITY DEFINER RPCs; never stored in `public.user_api_keys`
--     and never returned to browser clients.
--   - Clients receive only masked `key_hint` (e.g. "sk-ant-…4f2c"),
--     timestamps, default-run flag, run count, and estimated spend.
--   - Deleting a key removes both the metadata row and the Vault secret.
-- =====================================================================

-- ---------- 1. Extend user_api_keys metadata columns ------------------

alter table public.user_api_keys
  add column if not exists use_by_default boolean not null default true,
  add column if not exists run_count int not null default 0 check (run_count >= 0),
  add column if not exists estimated_spend_usd numeric(10,4) not null default 0 check (estimated_spend_usd >= 0);

-- ---------- 2. Helper: deterministic API key masking ------------------

create or replace function public.mask_api_key(p_key text) returns text
language plpgsql immutable set search_path = public as $$
declare
  trimmed text := btrim(coalesce(p_key, ''));
  prefix text;
  suffix text;
begin
  if length(trimmed) <= 8 then
    return '…' || right(trimmed, 4);
  end if;
  if trimmed like 'sk-ant-%' then
    prefix := 'sk-ant-';
  elsif trimmed like 'sk-proj-%' then
    prefix := 'sk-proj-';
  elsif trimmed like 'sk-%' then
    prefix := 'sk-';
  elsif trimmed like 'AIza%' then
    prefix := 'AIza';
  else
    prefix := left(trimmed, 4);
  end if;
  suffix := right(trimmed, 4);
  return prefix || '…' || suffix;
end $$;

-- ---------- 3. Vault-backed API key RPCs ------------------------------

-- Save or replace the caller's personal API key in Supabase Vault.
-- Returns metadata JSONB only (never the plaintext secret).
create or replace function public.upsert_user_api_key(
  p_provider text,
  p_api_key text,
  p_use_by_default boolean default true
) returns jsonb
language plpgsql security definer set search_path = public, vault as $$
declare
  uid uuid := (select auth.uid());
  clean_key text := btrim(coalesce(p_api_key, ''));
  existing_secret_id uuid;
  secret_id uuid;
  secret_name text;
  hint text;
  row_out public.user_api_keys;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;
  if p_provider not in ('anthropic', 'openai', 'gemini') then
    raise exception 'Unsupported AI provider: %', p_provider;
  end if;
  if length(clean_key) < 10 then
    raise exception 'API key appears too short';
  end if;

  hint := public.mask_api_key(clean_key);
  secret_name := 'user_api_key:' || uid::text || ':' || p_provider;

  select vault_secret_id into existing_secret_id
    from public.user_api_keys
   where user_id = uid and provider = p_provider;

  if existing_secret_id is not null and exists (select 1 from vault.secrets where id = existing_secret_id) then
    perform vault.update_secret(existing_secret_id, clean_key, secret_name, 'Personal BYOK AI research key');
    secret_id := existing_secret_id;
  else
    secret_id := vault.create_secret(clean_key, secret_name, 'Personal BYOK AI research key');
  end if;

  insert into public.user_api_keys (
    user_id, provider, vault_secret_id, key_hint, is_active, use_by_default, updated_at
  )
  values (
    uid, p_provider, secret_id, hint, true, coalesce(p_use_by_default, true), now()
  )
  on conflict (user_id, provider) do update
    set vault_secret_id = excluded.vault_secret_id,
        key_hint = excluded.key_hint,
        is_active = true,
        use_by_default = excluded.use_by_default,
        updated_at = now()
  returning * into row_out;

  return jsonb_build_object(
    'id', row_out.id,
    'provider', row_out.provider,
    'key_hint', row_out.key_hint,
    'is_active', row_out.is_active,
    'use_by_default', row_out.use_by_default,
    'run_count', row_out.run_count,
    'estimated_spend_usd', row_out.estimated_spend_usd,
    'last_validated_at', row_out.last_validated_at,
    'created_at', row_out.created_at,
    'updated_at', row_out.updated_at
  );
end $$;

-- Delete the caller's personal API key metadata AND purge its encrypted secret from Vault.
create or replace function public.delete_user_api_key(p_provider text) returns void
language plpgsql security definer set search_path = public, vault as $$
declare
  uid uuid := (select auth.uid());
  old_secret_id uuid;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  delete from public.user_api_keys
   where user_id = uid and provider = p_provider
  returning vault_secret_id into old_secret_id;

  if old_secret_id is not null then
    delete from vault.secrets where id = old_secret_id;
  end if;
end $$;

-- Toggle "For every new research run" default flag for a connected provider.
create or replace function public.set_user_api_key_default(
  p_provider text,
  p_use_by_default boolean
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  row_out public.user_api_keys;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  update public.user_api_keys
     set use_by_default = coalesce(p_use_by_default, false),
         updated_at = now()
   where user_id = uid and provider = p_provider
  returning * into row_out;

  if not found then
    raise exception 'No API key found for provider %', p_provider;
  end if;

  return jsonb_build_object(
    'id', row_out.id,
    'provider', row_out.provider,
    'key_hint', row_out.key_hint,
    'is_active', row_out.is_active,
    'use_by_default', row_out.use_by_default,
    'run_count', row_out.run_count,
    'estimated_spend_usd', row_out.estimated_spend_usd,
    'last_validated_at', row_out.last_validated_at,
    'created_at', row_out.created_at,
    'updated_at', row_out.updated_at
  );
end $$;

-- Validate that the caller's Vault secret exists and matches expected provider key format.
-- Never returns the decrypted key.
create or replace function public.validate_user_api_key(p_provider text) returns jsonb
language plpgsql security definer set search_path = public, vault as $$
declare
  uid uuid := (select auth.uid());
  rec public.user_api_keys;
  secret_val text;
  is_ok boolean := false;
  reason text := null;
  checked_at timestamptz := now();
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  select * into rec
    from public.user_api_keys
   where user_id = uid and provider = p_provider;

  if not found or rec.vault_secret_id is null then
    return jsonb_build_object('valid', false, 'reason', 'No key stored for this provider');
  end if;

  select decrypted_secret into secret_val
    from vault.decrypted_secrets
   where id = rec.vault_secret_id;

  if secret_val is null or length(btrim(secret_val)) < 10 then
    is_ok := false;
    reason := 'Stored Vault secret is missing or invalid';
  elsif p_provider = 'anthropic' and secret_val not like 'sk-ant-%' then
    is_ok := false;
    reason := 'Anthropic keys must start with sk-ant-';
  elsif p_provider = 'openai' and secret_val not like 'sk-%' then
    is_ok := false;
    reason := 'OpenAI keys must start with sk-';
  elsif p_provider = 'gemini' and secret_val not like 'AIza%' then
    is_ok := false;
    reason := 'Gemini keys must start with AIza';
  else
    is_ok := true;
  end if;

  if is_ok then
    update public.user_api_keys
       set last_validated_at = checked_at,
           updated_at = checked_at
     where id = rec.id;
  end if;

  return jsonb_build_object(
    'valid', is_ok,
    'reason', reason,
    'last_validated_at', case when is_ok then checked_at else rec.last_validated_at end
  );
end $$;

revoke execute on function public.mask_api_key(text) from public, anon;
revoke execute on function public.upsert_user_api_key(text, text, boolean) from public, anon;
revoke execute on function public.delete_user_api_key(text) from public, anon;
revoke execute on function public.set_user_api_key_default(text, boolean) from public, anon;
revoke execute on function public.validate_user_api_key(text) from public, anon;

grant execute on function public.upsert_user_api_key(text, text, boolean) to authenticated;
grant execute on function public.delete_user_api_key(text) to authenticated;
grant execute on function public.set_user_api_key_default(text, boolean) to authenticated;
grant execute on function public.validate_user_api_key(text) to authenticated;
