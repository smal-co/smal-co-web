-- =====================================================================
--  SMAL & CO · Migration 009 : sorties express (entraînements)
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev d'abord, puis smal-co-prod
--  une fois l'aperçu validé). Après 008.
--  Une sortie express est une ligne de « events » avec kind = 'sortie' :
--  elle hérite de TOUTES les règles existantes (cloison stricte Vélo / Trail,
--  réponses, covoiturage, discussion, corbeille, notifications).
--  Seul change le texte de la notification de création.
-- =====================================================================
begin;

alter table public.events add column kind text not null default 'course' check (kind in ('course', 'sortie'));

-- Même fonction que 005, texte adapté aux sorties.
create or replace function public.notify_events() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_actor text; v_going uuid[]; v_changes text;
begin
  if auth.uid() is null then return null; end if; -- reprise / serveur : silence
  v_actor := coalesce((select first_name from public.profiles where id = auth.uid()), 'Quelqu''un');
  if tg_op = 'INSERT' then
    if new.deleted_at is null then
      perform public.notify(array(select id from public.profiles), new.id, 'course',
        case when new.kind = 'sortie' then v_actor || ' lance une sortie !' else v_actor || ' a ajouté une course !' end,
        new.title || ' — ' || public.fr_date(new.event_date)
          || case when new.kind = 'sortie' then coalesce(' à ' || to_char(new.start_time, 'HH24"h"MI'), '') || '. Tu en es ?' else '. Découvre la compétition.' end);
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

commit;
