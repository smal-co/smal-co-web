-- =====================================================================
--  SMAL & CO · Tests des notifications (migration 005)
--  À LANCER SUR smal-co-dev UNIQUEMENT. Chaque ligne doit afficher ok = true.
--  Comptes fictifs (effacés à la fin) : M = Matthieu (auteur), L = Lucas,
--  Z = Zoé (a coupé « Nouvelles compétitions »), P = Paul (compte en attente).
-- =====================================================================
reset role;
create schema if not exists tests;
drop table if exists tests.notif_results;
create table tests.notif_results (n int, test text, ok boolean, detail text);
grant usage on schema tests to authenticated;
grant insert on tests.notif_results to authenticated;

delete from public.events where title like 'Test notif%';
delete from auth.users where email like '%@example.invalid';
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('00000000-0000-4000-8000-0000000000a1', 'm@example.invalid', '{"first_name": "Matthieu"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000a2', 'l@example.invalid', '{"first_name": "Lucas"}',    'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000a3', 'z@example.invalid', '{"first_name": "Zoé"}',      'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000a4', 'p@example.invalid', '{"first_name": "Paul"}',     'authenticated', 'authenticated');
update public.profiles set account_status = 'active'
  where id in ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a3');
update public.profiles set notification_prefs = notification_prefs || '{"courses": false}'
  where id = '00000000-0000-4000-8000-0000000000a3';

-- 1. M ajoute une course
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000a1", "role": "authenticated"}', false);
insert into public.events (pole, title, event_date, location) values ('trail', 'Test notif Guerlédan', '2027-04-20', 'Mûr-de-Bretagne');
reset role;
do $$
declare n_l int; n_z int; n_p int; n_m int; t text; msg text;
begin
  select count(*), max(title), max(message) into n_l, t, msg from public.notifications
    where recipient_user_id = '00000000-0000-4000-8000-0000000000a2' and notification_type = 'course';
  select count(*) into n_z from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000a3';
  select count(*) into n_p from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000a4';
  select count(*) into n_m from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000a1';
  insert into tests.notif_results values
    (1, 'Nouvelle course : Lucas est prévenu', n_l = 1, t || ' / ' || msg),
    (2, 'Nouvelle course : Zoé (catégorie coupée) ne reçoit rien', n_z = 0, n_z || ' notification(s)'),
    (3, 'Nouvelle course : compte en attente ne reçoit rien', n_p = 0, n_p || ' notification(s)'),
    (4, 'Nouvelle course : l''auteur ne se prévient pas lui-même', n_m = 0, n_m || ' notification(s)');
end $$;

-- 2. L devient partant (puis tente des choses interdites)
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000a2", "role": "authenticated"}', false);
insert into public.event_participants (event_id, user_id, status)
  select id, '00000000-0000-4000-8000-0000000000a2', 'partant' from public.events where title = 'Test notif Guerlédan';
do $$
declare n int;
begin
  select count(*) into n from public.notifications where recipient_user_id <> '00000000-0000-4000-8000-0000000000a2';
  insert into tests.notif_results values (5, 'Interdit : lire les notifications d''un autre', n = 0, n || ' visible(s)');

  begin
    insert into public.notifications (recipient_user_id, notification_type, title, message)
      values ('00000000-0000-4000-8000-0000000000a1', 'info', 'faux', 'faux');
    insert into tests.notif_results values (6, 'Interdit : fabriquer une notification', false, 'acceptée !');
  exception when others then insert into tests.notif_results values (6, 'Interdit : fabriquer une notification', true, 'refusé : ' || sqlerrm); end;

  begin
    perform public.notify(array['00000000-0000-4000-8000-0000000000a1'::uuid], null, 'info', 'faux', 'faux');
    insert into tests.notif_results values (7, 'Interdit : appeler la fonction d''envoi', false, 'acceptée !');
  exception when others then insert into tests.notif_results values (7, 'Interdit : appeler la fonction d''envoi', true, 'refusé : ' || sqlerrm); end;

  begin
    perform public.send_info('faux', 'faux');
    insert into tests.notif_results values (8, 'Interdit : message à l''équipe sans être admin', false, 'accepté !');
  exception when others then insert into tests.notif_results values (8, 'Interdit : message à l''équipe sans être admin', true, 'refusé : ' || sqlerrm); end;

  update public.notifications set is_read = true where recipient_user_id = '00000000-0000-4000-8000-0000000000a2';
  get diagnostics n = row_count;
  insert into tests.notif_results values (9, 'Autorisé : marquer ses notifications comme lues', n = 1, n || ' ligne(s)');

  begin
    update public.notifications set title = 'modifié' where recipient_user_id = '00000000-0000-4000-8000-0000000000a2';
    insert into tests.notif_results values (10, 'Interdit : modifier le texte d''une notification', false, 'accepté !');
  exception when others then insert into tests.notif_results values (10, 'Interdit : modifier le texte d''une notification', true, 'refusé : ' || sqlerrm); end;

  begin
    insert into public.push_subscriptions (user_id, subscription_endpoint, subscription_keys)
      values ('00000000-0000-4000-8000-0000000000a1', 'https://push.example.invalid/x', '{}');
    insert into tests.notif_results values (11, 'Interdit : abonner le téléphone d''un autre', false, 'accepté !');
  exception when others then insert into tests.notif_results values (11, 'Interdit : abonner le téléphone d''un autre', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;
do $$
declare n int; msg text;
begin
  select count(*), max(message) into n, msg from public.notifications
    where recipient_user_id = '00000000-0000-4000-8000-0000000000a1' and notification_type = 'participation';
  insert into tests.notif_results values (12, 'Participation : le créateur de la course est prévenu', n = 1, msg);
end $$;

-- 3. M modifie deux fois la course, puis la met à la corbeille ; M devient admin et écrit à l'équipe
insert into public.user_roles (user_id) values ('00000000-0000-4000-8000-0000000000a1');
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000a1", "role": "authenticated"}', false);
update public.events set location = 'Guerlédan', start_time = '09:00' where title = 'Test notif Guerlédan';
update public.events set start_time = '09:30' where title = 'Test notif Guerlédan';
update public.events set description = 'détail sans importance' where title = 'Test notif Guerlédan';
update public.events set deleted_at = now() where title = 'Test notif Guerlédan';
select public.send_info('Assemblée générale', 'Rendez-vous samedi 10 h au local.');
reset role;
do $$
declare n_mod int; n_ann int; n_info_z int; msg text;
begin
  select count(*), max(message) into n_mod, msg from public.notifications
    where recipient_user_id = '00000000-0000-4000-8000-0000000000a2' and notification_type = 'modification';
  insert into tests.notif_results values (13, 'Modification : le participant est prévenu une seule fois (anti-excès)', n_mod = 1, n_mod || ' · ' || msg);
  select count(*) into n_ann from public.notifications
    where recipient_user_id = '00000000-0000-4000-8000-0000000000a2' and notification_type = 'annulation';
  insert into tests.notif_results values (14, 'Corbeille : le participant est prévenu', n_ann = 1, n_ann || ' notification(s)');
  select count(*) into n_info_z from public.notifications
    where recipient_user_id = '00000000-0000-4000-8000-0000000000a3' and notification_type = 'info';
  insert into tests.notif_results values (15, 'Info de l''association : reçue par Zoé', n_info_z = 1, n_info_z || ' notification(s)');
end $$;
select set_config('request.jwt.claims', '', false);

delete from public.events where title like 'Test notif%';
delete from public.activity_log where detail like 'Test notif%';
delete from auth.users where email like '%@example.invalid';
select n, ok, test, detail from tests.notif_results order by n;
