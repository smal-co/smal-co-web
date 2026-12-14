-- =====================================================================
--  SMAL & CO · Migration 010 : Staff exclusif
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev d'abord, puis smal-co-prod
--  une fois l'aperçu validé). Après 009.
--  « Staff » = status 'pas-dispo' + staff_available = true (je ne cours pas,
--  j'aide). On ne peut plus être coureur ET staff sur la même course.
-- =====================================================================
begin;

-- Nettoyage des anciens doublons : le statut coureur l'emporte, le staff est retiré.
update public.event_participants set staff_available = false
  where staff_available and status <> 'pas-dispo';

alter table public.event_participants add constraint participants_staff_exclusif
  check (not staff_available or status = 'pas-dispo');

commit;
