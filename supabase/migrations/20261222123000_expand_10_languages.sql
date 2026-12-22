-- =====================================================================
-- Issue #29: Expand preferred_lang support from 3 languages to 10
-- languages (en, he, fr, es, pt, de, ru, ar, ja, zh) including RTL
-- support for Hebrew (he) and Arabic (ar).
-- =====================================================================

alter table public.profiles
  drop constraint if exists profiles_preferred_lang_check;

alter table public.profiles
  add constraint profiles_preferred_lang_check
  check (
    preferred_lang is null
    or preferred_lang in ('en', 'he', 'fr', 'es', 'pt', 'de', 'ru', 'ar', 'ja', 'zh')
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

  if p_preferred_lang is not null
     and p_preferred_lang not in ('en', 'he', 'fr', 'es', 'pt', 'de', 'ru', 'ar', 'ja', 'zh') then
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
