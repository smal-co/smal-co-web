-- =====================================================================
--  SMAL & CO · Migration 007 : Acte 2 (photos des courses, discussion,
--  notifications au choix)
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev d'abord, puis smal-co-prod
--  une fois l'aperçu validé). Après 006.
--  - Photo de bannière par course : espace « course-photos » PRIVÉ ;
--    visible des membres du pôle de la course, changée par son créateur
--    ou un admin. events.image_url = chemin du fichier (<id course>/….jpg).
--  - Discussion sur chaque course (event_comments) : mêmes cloisons
--    Vélo / Trail que les courses ; on efface son message (admin : tous).
--  - Deux nouvelles catégories de notifications, au choix dans le profil :
--    « commentaires » et « covoiturage ».
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Qui voit / qui modifie une course (utilisées par les règles ci-dessous)
-- ---------------------------------------------------------------------
create function public.can_see_event(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_member() and exists (select 1 from public.events e
    where e.id = p_event and e.pole = any (public.my_poles()));
$$;
create function public.can_edit_event(p_event uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_member() and exists (select 1 from public.events e
    where e.id = p_event and e.pole = any (public.my_poles())
      and (e.created_by = auth.uid() or public.is_admin()));
$$;

-- ---------------------------------------------------------------------
-- 2. Photos des courses
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('course-photos', 'course-photos', false, 614400, array['image/jpeg', 'image/webp']);  -- 600 Ko max (le site réduit la photo)

create policy smal_course_photos_select on storage.objects for select to authenticated
  using (bucket_id = 'course-photos' and public.can_see_event(nullif((storage.foldername(name))[1], '')::uuid));
create policy smal_course_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'course-photos' and public.can_edit_event(nullif((storage.foldername(name))[1], '')::uuid));
create policy smal_course_photos_update on storage.objects for update to authenticated
  using (bucket_id = 'course-photos' and public.can_edit_event(nullif((storage.foldername(name))[1], '')::uuid))
  with check (bucket_id = 'course-photos' and public.can_edit_event(nullif((storage.foldername(name))[1], '')::uuid));
create policy smal_course_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'course-photos' and public.can_edit_event(nullif((storage.foldername(name))[1], '')::uuid));

-- La photo d'une course est forcément rangée dans le dossier de cette course.
update public.events set image_url = null
  where image_url is not null and image_url !~ '^[0-9a-f-]{36}/[0-9]{10,16}\.(jpg|webp)$';
alter table public.events drop constraint events_image_url_check;
alter table public.events add constraint events_image_url_check
  check (image_url ~ '^[0-9a-f-]{36}/[0-9]{10,16}\.(jpg|webp)$' and split_part(image_url, '/', 1) = id::text);

-- ---------------------------------------------------------------------
-- 3. Discussion sur chaque course
-- ---------------------------------------------------------------------
create table public.event_comments (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index event_comments_event on public.event_comments (event_id, created_at);
alter table public.event_comments enable row level security;

-- Le site n'écrit que la course et le texte : auteur et date sont fixés par la base.
revoke all on public.event_comments from anon, authenticated;
grant select, delete on public.event_comments to authenticated;
grant insert (event_id, body) on public.event_comments to authenticated;

create policy comments_select on public.event_comments for select to authenticated
  using (public.can_see_event(event_id));
create policy comments_insert on public.event_comments for insert to authenticated
  with check (user_id = (select auth.uid()) and public.can_see_event(event_id)
    and exists (select 1 from public.events e where e.id = event_id and e.deleted_at is null));
create policy comments_delete on public.event_comments for delete to authenticated
  using (public.can_see_event(event_id) and (user_id = (select auth.uid()) or public.is_admin()));

alter publication supabase_realtime add table public.event_comments;

-- ---------------------------------------------------------------------
-- 4. Notifications : deux catégories de plus
-- ---------------------------------------------------------------------
alter table public.notifications drop constraint notifications_notification_type_check;
alter table public.notifications add constraint notifications_notification_type_check
  check (notification_type in ('course', 'participation', 'modification', 'annulation', 'rappel', 'info', 'commentaire', 'covoiturage'));
alter table public.profiles alter column notification_prefs set default
  '{"courses": true, "participations": true, "modifications": true, "rappels": true, "infos": true, "commentaires": true, "covoiturage": true}';

-- Même fonction que 006, avec les deux catégories ; anti-excès de 15 min pour la discussion.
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
          when 'rappel' then 'rappels' when 'info' then 'infos'
          when 'commentaire' then 'commentaires' when 'covoiturage' then 'covoiturage'
          else 'modifications' end)::boolean, true)
    and not (p_type in ('participation', 'modification', 'commentaire', 'covoiturage') and exists (
          select 1 from public.notifications n
          where n.recipient_user_id = p.id and n.event_id = p_event and n.notification_type = p_type
            and n.actor_user_id is not distinct from auth.uid()
            and n.created_at > now() - case when p_type = 'commentaire' then interval '15 minutes' else interval '6 hours' end));
end $$;
revoke execute on function public.notify(uuid[], uuid, text, text, text) from public, anon, authenticated;

-- Nouveau message : prévient les participants, le créateur et ceux qui ont déjà écrit.
create function public.notify_comments() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_title text; v_rcpt uuid[];
begin
  if auth.uid() is null then return null; end if;
  select title into v_title from public.events where id = new.event_id and deleted_at is null;
  if not found then return null; end if;
  v_actor := coalesce((select first_name from public.profiles where id = new.user_id), 'Quelqu''un');
  select array_agg(distinct u) into v_rcpt from (
    select user_id as u from public.event_participants where event_id = new.event_id and status <> 'pas-dispo'
    union select created_by from public.events where id = new.event_id
    union select user_id from public.event_comments where event_id = new.event_id) x
  where u is not null;
  perform public.notify(coalesce(v_rcpt, '{}'), new.event_id, 'commentaire',
    'Discussion · ' || v_title, v_actor || ' : ' || left(btrim(new.body), 200));
  return null;
end $$;
create trigger event_comments_notify after insert on public.event_comments
  for each row execute function public.notify_comments();

-- Covoiturage : quelqu'un propose des places ou en cherche -> les autres participants.
create function public.notify_carpool() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_title text; v_rcpt uuid[];
begin
  if auth.uid() is null or new.carpool = '' then return null; end if;
  if tg_op = 'UPDATE' and new.carpool = old.carpool then return null; end if;
  select title into v_title from public.events where id = new.event_id and deleted_at is null;
  if not found then return null; end if;
  v_actor := coalesce((select first_name from public.profiles where id = new.user_id), 'Quelqu''un');
  select array_agg(user_id) into v_rcpt from public.event_participants
    where event_id = new.event_id and status <> 'pas-dispo';
  perform public.notify(coalesce(v_rcpt, '{}'), new.event_id, 'covoiturage', 'Covoiturage · ' || v_title,
    case when new.carpool = 'propose'
      then v_actor || ' propose ' || new.carpool_seats || ' place(s)' || coalesce(' depuis ' || new.carpool_city, '') || '.'
      else v_actor || ' cherche une place' || coalesce(' depuis ' || new.carpool_city, '') || '.' end);
  return null;
end $$;
create trigger event_participants_carpool after insert or update on public.event_participants
  for each row execute function public.notify_carpool();

commit;
