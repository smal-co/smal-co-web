-- =====================================================================
--  SMAL & CO · Migration 006 : cloison stricte entre calendrier Vélo et Trail
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev, puis smal-co-prod).
--  - Chaque compte a ses pôles (profiles.poles) : {velo}, {trail} ou les deux.
--    Seul un administrateur les change. Les administrateurs voient tout.
--  - Un membre ne voit QUE les courses, réponses, membres, photos et
--    notifications de ses pôles : c'est la base qui l'impose (RLS), pas le site.
--  - Comptes déjà créés : rattachés aux DEUX pôles (rien ne disparaît) ;
--    à corriger ensuite dans « Membres ». Nouveaux comptes : aucun pôle tant
--    qu'un admin ne l'a pas choisi (l'invitation l'impose).
-- =====================================================================
begin;

alter table public.profiles add column poles text[] not null default '{}'
  check (poles <@ array['velo', 'trail']::text[]);
update public.profiles set poles = array['velo', 'trail'];

-- Pôles accessibles à la personne connectée (admin = les deux).
create function public.my_poles() returns text[]
language sql stable security definer set search_path = '' as $$
  select case when public.is_admin() then array['velo', 'trail']::text[]
    else coalesce((select poles from public.profiles where id = auth.uid() and account_status = 'active'), '{}') end;
$$;

-- Peut-on voir ce membre ? Soi-même, un admin voit tout, sinon un pôle en commun
-- (les administrateurs restent visibles de tous : ce sont les contacts de l'association).
create function public.can_see_profile(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select target = auth.uid() or public.is_admin() or (public.is_member() and exists (
    select 1 from public.profiles p where p.id = target
      and (p.poles && public.my_poles() or exists (select 1 from public.user_roles r where r.user_id = p.id))));
$$;

-- Seul un admin change les pôles d'un compte.
create or replace function public.profiles_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and not public.is_admin() and (
       new.id is distinct from old.id
    or new.first_name is distinct from old.first_name
    or new.last_name is distinct from old.last_name
    or new.account_status is distinct from old.account_status
    or new.legacy_membre_id is distinct from old.legacy_membre_id
    or new.poles is distinct from old.poles
    or new.created_at is distinct from old.created_at) then
    raise exception 'Ce champ ne peut être modifié que par un administrateur.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;

-- Profils
drop policy profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (public.can_see_profile(id));

-- Courses : uniquement celles de ses pôles, pour lire, ajouter et modifier.
drop policy events_select on public.events;
drop policy events_insert on public.events;
drop policy events_update on public.events;
create policy events_select on public.events for select to authenticated
  using (public.is_member() and pole = any (public.my_poles()));
create policy events_insert on public.events for insert to authenticated
  with check (public.is_member() and created_by = (select auth.uid()) and pole = any (public.my_poles()));
create policy events_update on public.events for update to authenticated
  using (public.is_member() and pole = any (public.my_poles()) and (created_by = (select auth.uid()) or public.is_admin()))
  with check (public.is_member() and pole = any (public.my_poles()) and (created_by = (select auth.uid()) or public.is_admin()));

-- Réponses : uniquement sur les courses de ses pôles.
drop policy participants_select on public.event_participants;
drop policy participants_insert on public.event_participants;
drop policy participants_update on public.event_participants;
create policy participants_select on public.event_participants for select to authenticated
  using (public.is_member() and exists (select 1 from public.events e
    where e.id = event_participants.event_id and e.pole = any (public.my_poles())));
create policy participants_insert on public.event_participants for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_member() and exists (select 1 from public.events e
    where e.id = event_participants.event_id and e.deleted_at is null and e.pole = any (public.my_poles())));
create policy participants_update on public.event_participants for update to authenticated
  using (user_id = (select auth.uid()) and public.is_member())
  with check (user_id = (select auth.uid()) and public.is_member() and exists (select 1 from public.events e
    where e.id = event_participants.event_id and e.deleted_at is null and e.pole = any (public.my_poles())));

-- Photos : seulement celles des membres qu'on a le droit de voir.
drop policy smal_avatars_select on storage.objects;
create policy smal_avatars_select on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and public.is_member()
    and public.can_see_profile(nullif((storage.foldername(name))[1], '')::uuid));

-- Notifications : jamais pour une course d'un pôle que le destinataire ne voit pas.
create or replace function public.notify(p_recipients uuid[], p_event uuid, p_type text, p_title text, p_message text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (recipient_user_id, actor_user_id, event_id, notification_type, title, message)
  select p.id, auth.uid(), p_event, p_type, left(p_title, 120), left(p_message, 500)
  from public.profiles p
  where p.id = any (p_recipients)
    and p.account_status = 'active'
    and p.id is distinct from auth.uid()
    and (p_event is null or exists (select 1 from public.events e where e.id = p_event
          and (e.pole = any (p.poles) or exists (select 1 from public.user_roles r where r.user_id = p.id))))
    and coalesce((p.notification_prefs ->> case p_type
          when 'course' then 'courses' when 'participation' then 'participations'
          when 'rappel' then 'rappels' when 'info' then 'infos' else 'modifications' end)::boolean, true)
    and not (p_type in ('participation', 'modification') and exists (
          select 1 from public.notifications n
          where n.recipient_user_id = p.id and n.event_id = p_event and n.notification_type = p_type
            and n.actor_user_id is not distinct from auth.uid() and n.created_at > now() - interval '6 hours'));
end $$;
revoke execute on function public.notify(uuid[], uuid, text, text, text) from public, anon, authenticated;

commit;
