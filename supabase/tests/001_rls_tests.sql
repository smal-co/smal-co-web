-- =====================================================================
--  SMAL & CO · Tests de sécurité (RLS) de la migration 001
-- =====================================================================
--  À LANCER SUR smal-dev UNIQUEMENT (Supabase → SQL Editor), autant de
--  fois que voulu. Crée 4 comptes fictifs (@example.invalid), tente les
--  actions interdites et autorisées, puis efface tout ce qu'il a créé.
--  Résultat : un tableau ; CHAQUE ligne doit afficher ok = true.
--
--  Comptes fictifs : A = admin, M = « Matthieu », L = « Lucas », S = suspendu.
-- =====================================================================
reset role;
create schema if not exists tests;
drop table if exists tests.rls_results;
create table tests.rls_results (n int, test text, ok boolean, detail text);
grant usage on schema tests to authenticated, anon;
grant insert on tests.rls_results to authenticated, anon;

-- Nettoyage d'un essai précédent interrompu
delete from public.activity_log where event_id in (select id from public.events where title like '[TEST]%');
delete from public.events where title like '[TEST]%';
delete from public.membership_requests where email like '%@example.invalid';
delete from auth.users where email like '%@example.invalid';
delete from public.activity_log where actor_id in (
  '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b',
  '00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-00000000000d');

-- Préparation (en tant que serveur)
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('00000000-0000-4000-8000-00000000000a', 'admin@example.invalid',    '{"first_name": "Test Admin"}',    'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000000b', 'matthieu@example.invalid', '{"first_name": "Test Matthieu"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000000c', 'lucas@example.invalid',    '{"first_name": "Test Lucas"}',    'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000000d', 'suspendu@example.invalid', '{"first_name": "Test Suspendu"}', 'authenticated', 'authenticated');
update public.profiles set account_status = 'active'
  where id in ('00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000c');
update public.profiles set account_status = 'suspended' where id = '00000000-0000-4000-8000-00000000000d';
insert into public.user_roles (user_id) values ('00000000-0000-4000-8000-00000000000a');
insert into public.events (id, pole, title, event_date, created_by) values
  ('00000000-0000-4000-8000-0000000000e1', 'velo', '[TEST] Course de Matthieu', '2027-03-15', '00000000-0000-4000-8000-00000000000b');
insert into public.event_participants (event_id, user_id, status) values
  ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-00000000000b', 'partant');
insert into public.notifications (recipient_user_id, notification_type, title, message) values
  ('00000000-0000-4000-8000-00000000000b', 'info', '[TEST] Notification de Matthieu', 'test');
insert into public.membership_requests (email, first_name) values ('demande@example.invalid', 'Test');


-- ---------------------------------------------------------------------
-- En tant que LUCAS (membre actif)
-- ---------------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-00000000000c", "role": "authenticated"}', false);
do $$
declare n int; u uuid;
begin
  begin
    update public.profiles set bio = 'piraté' where id = '00000000-0000-4000-8000-00000000000b';
    get diagnostics n = row_count;
    insert into tests.rls_results values (1, 'Interdit : modifier le profil d''un autre', n = 0, n || ' ligne modifiée');
  exception when others then insert into tests.rls_results values (1, 'Interdit : modifier le profil d''un autre', true, 'refusé : ' || sqlerrm); end;

  begin
    update public.profiles set account_status = 'active', first_name = 'Admin' where id = '00000000-0000-4000-8000-00000000000c';
    insert into tests.rls_results values (2, 'Interdit : changer son nom / statut de compte', false, 'accepté !');
  exception when others then insert into tests.rls_results values (2, 'Interdit : changer son nom / statut de compte', true, 'refusé : ' || sqlerrm); end;

  begin
    update public.events set title = 'piraté' where id = '00000000-0000-4000-8000-0000000000e1';
    get diagnostics n = row_count;
    insert into tests.rls_results values (3, 'Interdit : modifier la course d''un autre', n = 0, n || ' ligne modifiée');
  exception when others then insert into tests.rls_results values (3, 'Interdit : modifier la course d''un autre', true, 'refusé : ' || sqlerrm); end;

  begin
    update public.events set deleted_at = now() where id = '00000000-0000-4000-8000-0000000000e1';
    get diagnostics n = row_count;
    insert into tests.rls_results values (4, 'Interdit : mettre à la corbeille la course d''un autre', n = 0, n || ' ligne modifiée');
  exception when others then insert into tests.rls_results values (4, 'Interdit : mettre à la corbeille la course d''un autre', true, 'refusé : ' || sqlerrm); end;

  begin
    insert into public.event_participants (event_id, user_id, status)
      values ('00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-00000000000b', 'pas-dispo');
    insert into tests.rls_results values (5, 'Interdit : participation au nom d''un autre', false, 'accepté !');
  exception when others then insert into tests.rls_results values (5, 'Interdit : participation au nom d''un autre', true, 'refusé : ' || sqlerrm); end;

  begin
    update public.event_participants set status = 'pas-dispo' where user_id = '00000000-0000-4000-8000-00000000000b';
    get diagnostics n = row_count;
    insert into tests.rls_results values (6, 'Interdit : modifier la participation d''un autre', n = 0, n || ' ligne modifiée');
  exception when others then insert into tests.rls_results values (6, 'Interdit : modifier la participation d''un autre', true, 'refusé : ' || sqlerrm); end;

  select count(*) into n from public.notifications where recipient_user_id = '00000000-0000-4000-8000-00000000000b';
  insert into tests.rls_results values (7, 'Interdit : lire les notifications d''un autre', n = 0, n || ' visible(s)');

  begin
    insert into public.user_roles (user_id) values ('00000000-0000-4000-8000-00000000000c');
    insert into tests.rls_results values (8, 'Interdit : se nommer administrateur', false, 'accepté !');
  exception when others then insert into tests.rls_results values (8, 'Interdit : se nommer administrateur', true, 'refusé : ' || sqlerrm); end;

  select count(*) into n from public.membership_requests;
  insert into tests.rls_results values (9, 'Interdit : voir les demandes d''inscription (admin)', n = 0, n || ' visible(s)');
  select count(*) into n from public.activity_log;
  insert into tests.rls_results values (10, 'Interdit : voir l''historique (admin)', n = 0, n || ' visible(s)');

  insert into public.events (pole, title, event_date, created_by)
    values ('trail', '[TEST] Course de Lucas', '2027-04-20', '00000000-0000-4000-8000-00000000000b')
    returning created_by into u;
  insert into tests.rls_results values (11, 'Créer une course au nom d''un autre → créateur = soi', u = '00000000-0000-4000-8000-00000000000c', 'créateur : ' || u);

  begin
    insert into public.event_participants (event_id, status) values ('00000000-0000-4000-8000-0000000000e1', 'peut-etre');
    insert into tests.rls_results values (12, 'Autorisé : répondre pour soi', true, 'ok');
  exception when others then insert into tests.rls_results values (12, 'Autorisé : répondre pour soi', false, sqlerrm); end;

  update public.profiles set bio = 'Trail et vélo' where id = '00000000-0000-4000-8000-00000000000c';
  get diagnostics n = row_count;
  insert into tests.rls_results values (13, 'Autorisé : modifier sa propre bio', n = 1, n || ' ligne modifiée');

  select count(*) into n from public.events where title like '[TEST]%';
  insert into tests.rls_results values (14, 'Autorisé : voir toutes les courses', n = 2, n || ' visible(s)');
end $$;
reset role;


-- ---------------------------------------------------------------------
-- En tant que MATTHIEU (membre actif, créateur de la course e1)
-- ---------------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-00000000000b", "role": "authenticated"}', false);
do $$
declare n int;
begin
  update public.notifications set is_read = true where recipient_user_id = '00000000-0000-4000-8000-00000000000b';
  get diagnostics n = row_count;
  insert into tests.rls_results values (15, 'Autorisé : marquer sa notification comme lue', n = 1, n || ' ligne modifiée');

  begin
    update public.notifications set title = 'faux' where recipient_user_id = '00000000-0000-4000-8000-00000000000b';
    insert into tests.rls_results values (16, 'Interdit : réécrire une notification', false, 'accepté !');
  exception when others then insert into tests.rls_results values (16, 'Interdit : réécrire une notification', true, 'refusé : ' || sqlerrm); end;

  begin
    insert into public.notifications (recipient_user_id, notification_type, title, message)
      values ('00000000-0000-4000-8000-00000000000c', 'info', 'faux', 'faux');
    insert into tests.rls_results values (17, 'Interdit : fabriquer une notification', false, 'accepté !');
  exception when others then insert into tests.rls_results values (17, 'Interdit : fabriquer une notification', true, 'refusé : ' || sqlerrm); end;

  update public.events set location = 'Brest (29)' where id = '00000000-0000-4000-8000-0000000000e1';
  get diagnostics n = row_count;
  insert into tests.rls_results values (18, 'Autorisé : modifier sa propre course', n = 1, n || ' ligne modifiée');

  begin
    update public.events set created_by = '00000000-0000-4000-8000-00000000000c' where id = '00000000-0000-4000-8000-0000000000e1';
    insert into tests.rls_results values (19, 'Interdit : changer le créateur de sa course', false, 'accepté !');
  exception when others then insert into tests.rls_results values (19, 'Interdit : changer le créateur de sa course', true, 'refusé : ' || sqlerrm); end;

  begin
    delete from public.events where id = '00000000-0000-4000-8000-0000000000e1';
    get diagnostics n = row_count;
    insert into tests.rls_results values (20, 'Interdit : suppression définitive (admin)', n = 0, n || ' ligne supprimée');
  exception when others then insert into tests.rls_results values (20, 'Interdit : suppression définitive (admin)', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;


-- ---------------------------------------------------------------------
-- En tant que compte SUSPENDU
-- ---------------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-00000000000d", "role": "authenticated"}', false);
do $$
declare n int;
begin
  select count(*) into n from public.events;
  insert into tests.rls_results values (21, 'Compte suspendu : ne voit aucune course', n = 0, n || ' visible(s)');
  begin
    insert into public.events (pole, title, event_date) values ('velo', '[TEST] Suspendu', '2027-05-05');
    insert into tests.rls_results values (22, 'Compte suspendu : ne peut rien ajouter', false, 'accepté !');
  exception when others then insert into tests.rls_results values (22, 'Compte suspendu : ne peut rien ajouter', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;


-- ---------------------------------------------------------------------
-- En tant qu'ADMIN
-- ---------------------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-00000000000a", "role": "authenticated"}', false);
do $$
declare n int;
begin
  update public.events set title = '[TEST] Course de Matthieu (corrigée)' where id = '00000000-0000-4000-8000-0000000000e1';
  get diagnostics n = row_count;
  insert into tests.rls_results values (23, 'Admin : modifier la course d''un autre', n = 1, n || ' ligne modifiée');

  select count(*) into n from public.membership_requests;
  insert into tests.rls_results values (24, 'Admin : voir les demandes d''inscription', n >= 1, n || ' visible(s)');

  begin
    insert into public.user_roles (user_id, granted_by) values ('00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-00000000000a');
    delete from public.user_roles where user_id = '00000000-0000-4000-8000-00000000000c';
    insert into tests.rls_results values (25, 'Admin : nommer puis retirer un admin', true, 'ok');
  exception when others then insert into tests.rls_results values (25, 'Admin : nommer puis retirer un admin', false, sqlerrm); end;

  begin
    update public.profiles set account_status = 'suspended' where id = '00000000-0000-4000-8000-00000000000c';
    update public.profiles set account_status = 'active' where id = '00000000-0000-4000-8000-00000000000c';
    insert into tests.rls_results values (26, 'Admin : suspendre puis réactiver un compte', true, 'ok');
  exception when others then insert into tests.rls_results values (26, 'Admin : suspendre puis réactiver un compte', false, sqlerrm); end;

  begin
    update public.event_participants set status = 'pas-dispo' where user_id = '00000000-0000-4000-8000-00000000000b';
    get diagnostics n = row_count;
    insert into tests.rls_results values (27, 'Admin non plus : modifier la participation d''un autre', n = 0, n || ' ligne modifiée');
  exception when others then insert into tests.rls_results values (27, 'Admin non plus : modifier la participation d''un autre', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;


-- ---------------------------------------------------------------------
-- En tant que VISITEUR NON CONNECTÉ
-- ---------------------------------------------------------------------
set role anon;
select set_config('request.jwt.claims', '{"role": "anon"}', false);
do $$
declare n int;
begin
  begin
    select count(*) into n from public.events;
    insert into tests.rls_results values (28, 'Visiteur non connecté : ne voit aucune course', n = 0, n || ' visible(s)');
  exception when others then insert into tests.rls_results values (28, 'Visiteur non connecté : ne voit aucune course', true, 'refusé : ' || sqlerrm); end;
  begin
    select count(*) into n from public.profiles;
    insert into tests.rls_results values (29, 'Visiteur non connecté : ne voit aucun profil', n = 0, n || ' visible(s)');
  exception when others then insert into tests.rls_results values (29, 'Visiteur non connecté : ne voit aucun profil', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;
select set_config('request.jwt.claims', '', false);


-- ---------------------------------------------------------------------
-- Vérifications côté serveur, puis nettoyage complet
-- ---------------------------------------------------------------------
insert into tests.rls_results
  select 30, 'Historique : les actions des tests sont tracées', count(*) >= 4, count(*) || ' ligne(s)'
  from public.activity_log where event_id in (select id from public.events where title like '[TEST]%');

delete from public.activity_log where event_id in (select id from public.events where title like '[TEST]%');
delete from public.events where title like '[TEST]%';
delete from public.membership_requests where email like '%@example.invalid';
delete from auth.users where email like '%@example.invalid';
delete from public.activity_log where actor_id in (
  '00000000-0000-4000-8000-00000000000a', '00000000-0000-4000-8000-00000000000b',
  '00000000-0000-4000-8000-00000000000c', '00000000-0000-4000-8000-00000000000d');

select n, ok, test, detail from tests.rls_results order by n;
