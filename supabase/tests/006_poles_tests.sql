-- =====================================================================
--  SMAL & CO · Tests de la cloison Vélo / Trail (migration 006)
--  À LANCER SUR smal-co-dev UNIQUEMENT. Chaque ligne doit afficher ok = true.
--  Comptes fictifs (effacés à la fin) : V = Victor (Vélo), W = Willy (Vélo),
--  T = Tom (Trail), A = Anne (admin, aucun pôle coché).
-- =====================================================================
reset role;
create schema if not exists tests;
drop table if exists tests.pole_results;
create table tests.pole_results (n int, test text, ok boolean, detail text);
grant usage on schema tests to authenticated;
grant insert on tests.pole_results to authenticated;
select set_config('storage.allow_delete_query', 'true', false);

delete from public.events where title like 'Test pôle%';
delete from storage.objects where bucket_id = 'avatars' and name like '00000000-0000-4000-8000-0000000000b%';
delete from auth.users where email like '%@example.invalid';
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('00000000-0000-4000-8000-0000000000b1', 'v@example.invalid', '{"first_name": "Victor"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000b2', 'w@example.invalid', '{"first_name": "Willy"}',  'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000b3', 't@example.invalid', '{"first_name": "Tom"}',    'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-0000000000b4', 'a@example.invalid', '{"first_name": "Anne"}',   'authenticated', 'authenticated');
update public.profiles set account_status = 'active', poles = '{velo}'
  where id in ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000b2');
update public.profiles set account_status = 'active', poles = '{trail}' where id = '00000000-0000-4000-8000-0000000000b3';
update public.profiles set account_status = 'active', poles = '{}' where id = '00000000-0000-4000-8000-0000000000b4';
insert into public.user_roles (user_id) values ('00000000-0000-4000-8000-0000000000b4');
insert into storage.objects (bucket_id, name, owner) values
  ('avatars', '00000000-0000-4000-8000-0000000000b1/1765290000000.jpg', '00000000-0000-4000-8000-0000000000b1');

-- Victor (Vélo)
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000b1", "role": "authenticated"}', false);
insert into public.events (id, pole, title, event_date) values ('00000000-0000-4000-8000-0000000000e9', 'velo', 'Test pôle GP vélo', '2027-05-01');
do $$
begin
  begin
    insert into public.events (pole, title, event_date) values ('trail', 'Test pôle intrus', '2027-05-02');
    insert into tests.pole_results values (1, 'Interdit : un membre Vélo ajoute une course Trail', false, 'acceptée !');
  exception when others then insert into tests.pole_results values (1, 'Interdit : un membre Vélo ajoute une course Trail', true, 'refusé : ' || sqlerrm); end;
  begin
    update public.profiles set poles = '{velo,trail}' where id = '00000000-0000-4000-8000-0000000000b1';
    insert into tests.pole_results values (2, 'Interdit : s''ajouter soi-même au pôle Trail', false, 'accepté !');
  exception when others then insert into tests.pole_results values (2, 'Interdit : s''ajouter soi-même au pôle Trail', true, 'refusé : ' || sqlerrm); end;
end $$;
reset role;

-- Tom (Trail) : crée sa course, puis essaie de voir / répondre côté Vélo
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000b3", "role": "authenticated"}', false);
insert into public.events (pole, title, event_date) values ('trail', 'Test pôle Trail de Guerlédan', '2027-05-03');
do $$
declare n int;
begin
  select count(*) into n from public.events where title = 'Test pôle GP vélo';
  insert into tests.pole_results values (3, 'Cloison : Tom (Trail) ne voit pas la course Vélo', n = 0, n || ' visible(s)');
  select count(*) into n from public.profiles where id in ('00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000b2');
  insert into tests.pole_results values (4, 'Cloison : Tom ne voit pas les membres Vélo', n = 0, n || ' visible(s)');
  select count(*) into n from public.profiles where id = '00000000-0000-4000-8000-0000000000b4';
  insert into tests.pole_results values (5, 'Tom voit l''administratrice (contact de l''association)', n = 1, n || ' visible(s)');
  begin
    insert into public.event_participants (event_id, user_id, status)
      values ('00000000-0000-4000-8000-0000000000e9', '00000000-0000-4000-8000-0000000000b3', 'partant');
    insert into tests.pole_results values (6, 'Interdit : répondre à une course Vélo (identifiant connu)', false, 'acceptée !');
  exception when others then insert into tests.pole_results values (6, 'Interdit : répondre à une course Vélo (identifiant connu)', true, 'refusé : ' || sqlerrm); end;
  select count(*) into n from storage.objects where name like '00000000-0000-4000-8000-0000000000b1/%';
  insert into tests.pole_results values (7, 'Cloison : Tom ne voit pas la photo de Victor', n = 0, n || ' visible(s)');
end $$;
reset role;

-- Willy (Vélo) : voit Victor et sa course, pas celle de Tom
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000b2", "role": "authenticated"}', false);
do $$
declare n int;
begin
  select count(*) into n from public.events where title like 'Test pôle%';
  insert into tests.pole_results values (8, 'Willy (Vélo) voit la course Vélo et pas la Trail', n = 1, n || ' visible(s)');
  select count(*) into n from storage.objects where name like '00000000-0000-4000-8000-0000000000b1/%';
  insert into tests.pole_results values (9, 'Willy voit la photo de Victor (même pôle)', n = 1, n || ' visible(s)');
end $$;
reset role;

-- Notifications de nouvelle course
do $$
declare n_w int; n_t int; n_v int;
begin
  select count(*) into n_w from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000b2' and notification_type = 'course';
  select count(*) into n_t from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000b3' and notification_type = 'course';
  select count(*) into n_v from public.notifications where recipient_user_id = '00000000-0000-4000-8000-0000000000b1' and notification_type = 'course';
  insert into tests.pole_results values
    (10, 'Notification : Willy prévenu de la course Vélo seulement', n_w = 1, n_w || ' notification(s)'),
    (11, 'Notification : Tom pas prévenu de la course Vélo', n_t = 0, n_t || ' notification(s)'),
    (12, 'Notification : Victor (Vélo) pas prévenu de la course Trail', n_v = 0, n_v || ' notification(s)');
end $$;

-- Anne (admin) : voit tout, change les pôles
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000b4", "role": "authenticated"}', false);
do $$
declare n int;
begin
  select count(*) into n from public.events where title like 'Test pôle%';
  insert into tests.pole_results values (13, 'Admin : voit les deux calendriers', n = 2, n || ' visible(s)');
  update public.profiles set poles = '{velo,trail}' where id = '00000000-0000-4000-8000-0000000000b3';
  get diagnostics n = row_count;
  insert into tests.pole_results values (14, 'Admin : ouvre le pôle Vélo à Tom', n = 1, n || ' ligne(s)');
end $$;
reset role;
set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-0000000000b3", "role": "authenticated"}', false);
do $$
declare n int;
begin
  select count(*) into n from public.events where title like 'Test pôle%';
  insert into tests.pole_results values (15, 'Tom (désormais 2 pôles) voit les deux courses', n = 2, n || ' visible(s)');
end $$;
reset role;
select set_config('request.jwt.claims', '', false);

delete from public.events where title like 'Test pôle%';
delete from public.activity_log where detail like 'Test pôle%';
delete from storage.objects where bucket_id = 'avatars' and name like '00000000-0000-4000-8000-0000000000b%';
delete from auth.users where email like '%@example.invalid';
select n, ok, test, detail from tests.pole_results order by n;
