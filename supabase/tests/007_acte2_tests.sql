-- =====================================================================
--  SMAL & CO · Tests de la migration 007 (photos des courses, discussion,
--  notifications commentaires / covoiturage)
--  À LANCER SUR smal-co-dev UNIQUEMENT. Chaque ligne doit afficher ok = true.
--  Comptes fictifs (effacés à la fin) : V = Victor (Vélo), W = Willy (Vélo),
--  T = Tom (Trail).
-- =====================================================================
reset role;
create schema if not exists tests;
drop table if exists tests.acte2_results;
create table tests.acte2_results (n int, test text, ok boolean, detail text);
grant usage on schema tests to authenticated;
grant insert on tests.acte2_results to authenticated;
select set_config('storage.allow_delete_query', 'true', false);

delete from public.events where title like 'Test acte2%';
delete from storage.objects where bucket_id = 'course-photos' and name like '00000000-0000-4000-8000-0000000000f%';
delete from auth.users where email like '%@example.invalid';
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('00000000-0000-4000-8000-0000000000c1', 'v@example.invalid', '{"first_name": "Victor"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000c2', 'w@example.invalid', '{"first_name": "Willy"}',  'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000c3', 't@example.invalid', '{"first_name": "Tom"}',    'authenticated', 'authenticated');
update public.profiles set account_status = 'active', poles = '{velo}'
  where id in ('00000000-0000-4000-8000-0000000000c1', '00000000-0000-4000-8000-0000000000c2');
update public.profiles set account_status = 'active', poles = '{trail}' where id = '00000000-0000-4000-8000-0000000000c3';

-- Victor crée une course Vélo, y met une photo ; Willy est partant
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000c1", "role": "authenticated"}', false);
insert into public.events (id, pole, title, event_date) values ('00000000-0000-4000-8000-0000000000f1', 'velo', 'Test acte2 GP', '2027-06-01');
insert into storage.objects (bucket_id, name, owner) values
  ('course-photos', '00000000-0000-4000-8000-0000000000f1/1765290000000.jpg', '00000000-0000-4000-8000-0000000000c1');
do $$
declare n int;
begin
  update public.events set image_url = '00000000-0000-4000-8000-0000000000f1/1765290000000.jpg' where id = '00000000-0000-4000-8000-0000000000f1';
  get diagnostics n = row_count;
  insert into tests.acte2_results values (1, 'Le créateur met une photo sur sa course', n = 1, n || ' ligne(s)');
  begin
    update public.events set image_url = 'https://exemple.invalid/x.jpg' where id = '00000000-0000-4000-8000-0000000000f1';
    insert into tests.acte2_results values (2, 'Interdit : photo hors de l''espace privé (lien externe)', false, 'accepté !');
  exception when others then insert into tests.acte2_results values (2, 'Interdit : photo hors de l''espace privé (lien externe)', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000c2", "role": "authenticated"}', false);
insert into public.event_participants (event_id, status) values ('00000000-0000-4000-8000-0000000000f1', 'partant');
do $$
declare n int;
begin
  begin
    insert into storage.objects (bucket_id, name, owner) values
      ('course-photos', '00000000-0000-4000-8000-0000000000f1/1765290000001.jpg', '00000000-0000-4000-8000-0000000000c2');
    insert into tests.acte2_results values (3, 'Interdit : changer la photo d''une course d''un autre', false, 'accepté !');
  exception when others then insert into tests.acte2_results values (3, 'Interdit : changer la photo d''une course d''un autre', true, 'refusé : ' || sqlerrm); end;
  select count(*) into n from storage.objects where bucket_id = 'course-photos' and name like '00000000-0000-4000-8000-0000000000f1/%';
  insert into tests.acte2_results values (4, 'Willy (même pôle) voit la photo de la course', n = 1, n || ' visible(s)');
  begin
    insert into public.event_comments (event_id, body, created_at) values ('00000000-0000-4000-8000-0000000000f1', 'Antidaté', '2020-01-01');
    insert into tests.acte2_results values (5, 'Interdit : choisir la date d''un message', false, 'accepté !');
  exception when others then insert into tests.acte2_results values (5, 'Interdit : choisir la date d''un message', true, 'refusé : ' || sqlerrm); end;
end $$;
insert into public.event_comments (event_id, body) values ('00000000-0000-4000-8000-0000000000f1', 'Qui part de Brest ?');
update public.event_participants set carpool = 'cherche', carpool_city = 'Brest' where event_id = '00000000-0000-4000-8000-0000000000f1';
reset role;

-- Tom (Trail) : ne voit ni la discussion ni la photo, ne peut pas écrire
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000c3", "role": "authenticated"}', false);
do $$
declare n int;
begin
  select count(*) into n from public.event_comments where event_id = '00000000-0000-4000-8000-0000000000f1';
  insert into tests.acte2_results values (6, 'Cloison : Tom ne voit pas la discussion Vélo', n = 0, n || ' visible(s)');
  select count(*) into n from storage.objects where bucket_id = 'course-photos' and name like '00000000-0000-4000-8000-0000000000f1/%';
  insert into tests.acte2_results values (7, 'Cloison : Tom ne voit pas la photo de la course Vélo', n = 0, n || ' visible(s)');
  begin
    insert into public.event_comments (event_id, body) values ('00000000-0000-4000-8000-0000000000f1', 'Intrus');
    insert into tests.acte2_results values (8, 'Interdit : écrire sur une course Vélo', false, 'accepté !');
  exception when others then insert into tests.acte2_results values (8, 'Interdit : écrire sur une course Vélo', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;

-- Victor : ne peut pas effacer le message de Willy ; a reçu les notifications
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000c1", "role": "authenticated"}', false);
do $$
declare n int;
begin
  delete from public.event_comments where event_id = '00000000-0000-4000-8000-0000000000f1';
  get diagnostics n = row_count;
  insert into tests.acte2_results values (9, 'Interdit : effacer le message d''un autre', n = 0, n || ' effacé(s)');
end $$;
reset role;
do $$
declare n_c int; n_v int;
begin
  select count(*) into n_c from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000c1' and notification_type = 'commentaire';
  select count(*) into n_v from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000c1' and notification_type = 'covoiturage';
  insert into tests.acte2_results values
    (10, 'Notification : le créateur est prévenu du message', n_c = 1, n_c || ' notification(s)'),
    (11, 'Notification covoiturage : seulement aux participants (Victor ne l''est pas)', n_v = 0, n_v || ' notification(s)');
end $$;
select set_config('request.jwt.claims', '', false);

delete from public.events where title like 'Test acte2%';
delete from public.activity_log where detail like 'Test acte2%';
delete from storage.objects where bucket_id = 'course-photos' and name like '00000000-0000-4000-8000-0000000000f%';
delete from auth.users where email like '%@example.invalid';
select n, ok, test, detail from tests.acte2_results order by n;
