-- =====================================================================
-- Issue #100: Accept new Google AI Studio Gemini Authorization keys
-- (`AQ.` prefix) alongside legacy `AIza` keys in BYOK key masking and
-- Vault key format validation.
-- =====================================================================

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
  elsif trimmed like 'AQ.%' then
    prefix := 'AQ.';
  elsif trimmed like 'AIza%' then
    prefix := 'AIza';
  else
    prefix := left(trimmed, 4);
  end if;
  suffix := right(trimmed, 4);
  return prefix || '…' || suffix;
end $$;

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
  elsif p_provider = 'gemini' and secret_val not like 'AQ.%' and secret_val not like 'AIza%' then
    is_ok := false;
    reason := 'Gemini keys must start with AQ. or AIza';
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
revoke execute on function public.validate_user_api_key(text) from public, anon;
grant execute on function public.validate_user_api_key(text) to authenticated;
