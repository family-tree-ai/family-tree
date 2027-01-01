-- =====================================================================
-- Issue #40: User Settings — Profile, Language & Notification Preferences
--
-- Adds preferred_lang and notification_prefs to public.profiles and
-- provides a safe SECURITY DEFINER RPC (update_my_profile) so signed-in
-- users can update their own settings without ever modifying `role` or
-- `person_id`.
-- =====================================================================

alter table public.profiles
  add column if not exists preferred_lang text check (preferred_lang is null or preferred_lang in ('he', 'en', 'fr')),
  add column if not exists notification_prefs jsonb not null default jsonb_build_object(
    'research_completed', true,
    'connection_match', true,
    'backup_reminders', true
  );

create or replace function public.update_my_profile(
  p_display_name text default null,
  p_avatar_url text default null,
  p_preferred_lang text default null,
  p_notification_prefs jsonb default null
) returns public.profiles
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := (select auth.uid());
  row_out public.profiles;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  if p_preferred_lang is not null and p_preferred_lang not in ('he', 'en', 'fr') then
    raise exception 'Unsupported language: %', p_preferred_lang;
  end if;

  update public.profiles
     set display_name = case
           when p_display_name is not null then nullif(btrim(p_display_name), '')
           else display_name
         end,
         avatar_url = case
           when p_avatar_url is not null then nullif(btrim(p_avatar_url), '')
           else avatar_url
         end,
         preferred_lang = coalesce(p_preferred_lang, preferred_lang),
         notification_prefs = case
           when p_notification_prefs is not null then
             jsonb_build_object(
               'research_completed', coalesce((p_notification_prefs ->> 'research_completed')::boolean, true),
               'connection_match', coalesce((p_notification_prefs ->> 'connection_match')::boolean, true),
               'backup_reminders', coalesce((p_notification_prefs ->> 'backup_reminders')::boolean, true)
             )
           else notification_prefs
         end
   where user_id = uid
  returning * into row_out;

  if not found then
    raise exception 'Profile not found';
  end if;

  return row_out;
end $$;

-- Helper for background notification senders: checks whether a user opted in to a notification key.
create or replace function public.should_notify_user(p_user_id uuid, p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select coalesce((notification_prefs ->> p_key)::boolean, true)
    from public.profiles
    where user_id = p_user_id
  ), true)
$$;

revoke execute on function public.update_my_profile(text, text, text, jsonb) from public, anon;
grant execute on function public.update_my_profile(text, text, text, jsonb) to authenticated;

revoke execute on function public.should_notify_user(uuid, text) from public, anon, authenticated;
