-- =====================================================================
--  SMAL & CO · Migration 008 : disciplines et spécialités par sport
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev d'abord, puis smal-co-prod
--  une fois l'aperçu validé). Après 007.
--  - profiles.disciplines : ex. {velo:route, velo:gravel, trail:trail}
--  - profiles.specialties : ex. {velo:grimpeur, trail:20-30}
--    Préfixe velo: / trail: = le sport concerné (un bi-sport remplit les deux).
--  - Chacun modifie les siens (règles existantes du profil) ; la liste des
--    valeurs autorisées est imposée ici.
--  - Les anciennes disciplines (cyclisme, trail, course) sont reprises.
-- =====================================================================
begin;

alter table public.profiles
  add column disciplines text[] not null default '{}' check (cardinality(disciplines) <= 12 and disciplines <@ array[
    'velo:route', 'velo:vtt', 'velo:piste', 'velo:gravel', 'velo:cyclocross',
    'trail:trail', 'trail:bitume', 'trail:cross', 'trail:marathon']::text[]),
  add column specialties text[] not null default '{}' check (cardinality(specialties) <= 13 and specialties <@ array[
    'velo:rouleur', 'velo:grimpeur', 'velo:puncheur', 'velo:sprinteur', 'velo:polyvalent', 'velo:baroudeur',
    'trail:5-10', 'trail:10-20', 'trail:20-30', 'trail:30-60', 'trail:60+', 'trail:ultra', 'trail:kv']::text[]);

update public.profiles p set disciplines = array_remove(array[
    case when 'cyclisme' = any (array[p.primary_discipline] || p.secondary_disciplines) then 'velo:route' end,
    case when 'trail' = any (array[p.primary_discipline] || p.secondary_disciplines) then 'trail:trail' end,
    case when 'course' = any (array[p.primary_discipline] || p.secondary_disciplines) then 'trail:bitume' end
  ], null);

commit;
