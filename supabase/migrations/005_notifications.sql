-- =====================================================================
--  SMAL & CO · Migration 005 : notifications (centre de notifications + push)
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev, puis smal-co-prod).
--  - Les notifications sont créées UNIQUEMENT par la base (déclencheurs),
--    jamais par le navigateur : un membre ne peut pas en fabriquer.
--  - Chacun choisit ses catégories (profiles.notification_prefs).
--  - Pas de notification pour la reprise de l'ancien calendrier (clé serveur).
--  - Anti-excès : une même personne qui change plusieurs fois sa réponse
--    ou modifie plusieurs fois une course ne déclenche qu'une notification
--    par course et par destinataire toutes les 6 heures.
--  - Push : chaque notification créée est signalée à /api/push (Cloudflare),
--    qui l'envoie sur les téléphones abonnés. L'adresse et le secret partagé
--    sont rangés dans private.push_config (schéma non exposé au site).
-- =====================================================================
begin;

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table private.push_config (
  id int primary key default 1 check (id = 1),
  url text not null check (url ~ '^https://[^\s]+/api/push$'),
  secret text not null check (char_length(secret) >= 32)
);
revoke all on private.push_config from public, anon, authenticated;

-- Date en français : « 20 avril », « 1er mai ».
create function public.fr_date(d date) returns text
language sql immutable set search_path = '' as $$
  select case when extract(day from d) = 1 then '1er' else extract(day from d)::int::text end || ' '
    || (array['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août',
              'septembre', 'octobre', 'novembre', 'décembre'])[extract(month from d)::int]
$$;

-- Crée les notifications pour une liste de destinataires, en respectant :
-- compte actif, préférences, jamais à l'auteur de l'action, anti-excès.
create function public.notify(p_recipients uuid[], p_event uuid, p_type text, p_title text, p_message text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  insert into public.notifications (recipient_user_id, actor_user_id, event_id, notification_type, title, message)
  select p.id, auth.uid(), p_event, p_type, left(p_title, 120), left(p_message, 500)
  from public.profiles p
  where p.id = any (p_recipients)
    and p.account_status = 'active'
    and p.id is distinct from auth.uid()
    and coalesce((p.notification_prefs ->> case p_type
          when 'course' then 'courses' when 'participation' then 'participations'
          when 'rappel' then 'rappels' when 'info' then 'infos' else 'modifications' end)::boolean, true)
    and not (p_type in ('participation', 'modification') and exists (
          select 1 from public.notifications n
          where n.recipient_user_id = p.id and n.event_id = p_event and n.notification_type = p_type
            and n.actor_user_id is not distinct from auth.uid() and n.created_at > now() - interval '6 hours'));
end $$;
revoke execute on function public.notify(uuid[], uuid, text, text, text) from public, anon, authenticated;

-- Courses : ajout, modification importante, mise à la corbeille.
create function public.notify_events() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_going uuid[]; v_changes text;
begin
  if auth.uid() is null then return null; end if; -- reprise / serveur : silence
  v_actor := coalesce((select first_name from public.profiles where id = auth.uid()), 'Quelqu''un');
  if tg_op = 'INSERT' then
    if new.deleted_at is null then
      perform public.notify(array(select id from public.profiles), new.id, 'course',
        v_actor || ' a ajouté une course !',
        new.title || ' — ' || public.fr_date(new.event_date) || '. Découvre la compétition.');
    end if;
    return null;
  end if;

  select array_agg(user_id) into v_going from public.event_participants
    where event_id = new.id and status <> 'pas-dispo';
  if old.deleted_at is null and new.deleted_at is not null then
    perform public.notify(coalesce(v_going, '{}'), new.id, 'annulation',
      new.title || ' retirée du calendrier',
      v_actor || ' a retiré ' || new.title || ' (' || public.fr_date(new.event_date) || ').');
  elsif new.deleted_at is null and old.deleted_at is null then
    v_changes := array_to_string(array_remove(array[
      case when new.event_date is distinct from old.event_date or new.end_date is distinct from old.end_date
        then 'date : ' || public.fr_date(new.event_date) end,
      case when new.start_time is distinct from old.start_time
        then 'départ : ' || coalesce(to_char(new.start_time, 'HH24"h"MI'), 'non précisé') end,
      case when new.location is distinct from old.location
        then 'lieu : ' || coalesce(new.location, 'non précisé') end,
      case when new.title is distinct from old.title then 'nouveau nom' end
    ], null), ', ');
    if v_changes <> '' then
      perform public.notify(coalesce(v_going, '{}'), new.id, 'modification',
        new.title || ' a changé', v_actor || ' a modifié la course : ' || v_changes || '.');
    end if;
  end if;
  return null;
end $$;
create trigger events_notify after insert or update on public.events
  for each row execute function public.notify_events();

-- Participations : quelqu'un devient partant ou inscrit.
create function public.notify_participants() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_title text; v_date date; v_creator uuid; v_going uuid[];
begin
  if auth.uid() is null or new.status not in ('partant', 'inscrit') then return null; end if;
  if tg_op = 'UPDATE' and old.status in ('partant', 'inscrit') then return null; end if;
  select title, event_date, created_by into v_title, v_date, v_creator
    from public.events where id = new.event_id and deleted_at is null;
  if not found then return null; end if;
  v_actor := coalesce((select first_name from public.profiles where id = new.user_id), 'Quelqu''un');
  select array_agg(user_id) into v_going from public.event_participants
    where event_id = new.event_id and status <> 'pas-dispo';
  perform public.notify(coalesce(v_going, '{}'), new.event_id, 'participation',
    v_title || ' — ' || public.fr_date(v_date),
    v_actor || ' vient de rejoindre une compétition à laquelle tu participes.');
  if v_creator is not null and not (v_creator = any (coalesce(v_going, '{}'))) then
    perform public.notify(array[v_creator], new.event_id, 'participation',
      v_title || ' — ' || public.fr_date(v_date),
      v_actor || ' participe à la course que tu as ajoutée.');
  end if;
  return null;
end $$;
create trigger event_participants_notify after insert or update on public.event_participants
  for each row execute function public.notify_participants();

-- Rappels : 3 jours avant la clôture des inscriptions, aux partants et « peut-être ».
create function public.send_deadline_reminders() returns void
language plpgsql security definer set search_path = '' as $$
declare e record;
begin
  for e in select id, title, registration_deadline from public.events
           where deleted_at is null and registration_deadline = current_date + 3 loop
    perform public.notify(
      array(select user_id from public.event_participants where event_id = e.id and status in ('partant', 'peut-etre')),
      e.id, 'rappel', 'Inscriptions bientôt fermées',
      'Les inscriptions pour ' || e.title || ' ferment bientôt (' || public.fr_date(e.registration_deadline) || '). Pense à t''inscrire !');
  end loop;
end $$;
revoke execute on function public.send_deadline_reminders() from public, anon, authenticated;

-- Informations de l'association : envoyées par un administrateur à tous les membres.
create function public.send_info(p_title text, p_message text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Réservé aux administrateurs.' using errcode = '42501';
  end if;
  if char_length(trim(coalesce(p_title, ''))) not between 1 and 120
     or char_length(trim(coalesce(p_message, ''))) not between 1 and 500 then
    raise exception 'Titre (120 caractères max) et message (500 max) obligatoires.' using errcode = '22023';
  end if;
  perform public.notify(array(select id from public.profiles), null, 'info', trim(p_title), trim(p_message));
end $$;
revoke execute on function public.send_info(text, text) from public, anon;
grant execute on function public.send_info(text, text) to authenticated;

-- Push : chaque notification créée est signalée à /api/push, si le destinataire
-- a au moins un téléphone abonné et si la configuration existe.
create function public.push_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare c record;
begin
  select url, secret into c from private.push_config where id = 1;
  if found and exists (select 1 from public.push_subscriptions where user_id = new.recipient_user_id) then
    perform net.http_post(
      url := c.url,
      body := jsonb_build_object('id', new.id),
      headers := jsonb_build_object('Content-Type', 'application/json', 'X-Push-Secret', c.secret));
  end if;
  return null;
end $$;
create trigger notifications_push after insert on public.notifications
  for each row execute function public.push_notification();

-- Tâches de nuit : rappels à 7 h UTC, ménage des notifications de plus de 90 jours.
select cron.schedule('smal-rappels', '0 7 * * *', $$select public.send_deadline_reminders()$$);
select cron.schedule('smal-purge-notifications', '30 3 * * *',
  $$delete from public.notifications where created_at < now() - interval '90 days'$$);

commit;
