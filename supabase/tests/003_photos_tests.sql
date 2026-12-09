-- =====================================================================
--  SMAL & CO · Tests de sécurité des photos de profil (migration 003)
--  À LANCER SUR smal-co-dev UNIQUEMENT. Chaque ligne doit afficher ok = true.
--  Comptes fictifs : M = « Matthieu », L = « Lucas » (effacés à la fin).
-- =====================================================================
reset role;
create schema if not exists tests;
drop table if exists tests.photo_results;
create table tests.photo_results (n int, test text, ok boolean, detail text);
grant usage on schema tests to authenticated, anon;
grant insert on tests.photo_results to authenticated, anon;
-- Supabase bloque par défaut les suppressions directes de fichiers en SQL : autorisées pour ce test seulement (cette session).
select set_config('storage.allow_delete_query', 'true', false);

delete from storage.objects where bucket_id = 'avatars' and name like '00000000-0000-4000-8000-00000000000%';
delete from auth.users where email like '%@example.invalid';
insert into auth.users (id, email, raw_user_meta_data, aud, role) values
  ('00000000-0000-4000-8000-00000000000b', 'matthieu@example.invalid', '{"first_name": "Test Matthieu"}', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-8000-00000000000c', 'lucas@example.invalid',    '{"first_name": "Test Lucas"}',    'authenticated', 'authenticated');
update public.profiles set account_status = 'active'
  where id in ('00000000-0000-4000-8000-00000000000b', '00000000-0000-4000-8000-00000000000c');
insert into storage.objects (bucket_id, name, owner) values
  ('avatars', '00000000-0000-4000-8000-00000000000b/1765290000000.jpg', '00000000-0000-4000-8000-00000000000b');

set role authenticated;
select set_config('request.jwt.claims', '{"sub": "00000000-0000-4000-8000-00000000000c", "role": "authenticated"}', false);
do $$
declare n int;
begin
  begin
    insert into storage.objects (bucket_id, name, owner) values ('avatars', '00000000-0000-4000-8000-00000000000b/1765290000001.jpg', '00000000-0000-4000-8000-00000000000c');
    insert into tests.photo_results values (1, 'Interdit : déposer une photo dans le dossier d''un autre', false, 'accepté !');
  exception when others then insert into tests.photo_results values (1, 'Interdit : déposer une photo dans le dossier d''un autre', true, 'refusé : ' || sqlerrm); end;

  begin
    delete from storage.objects where name = '00000000-0000-4000-8000-00000000000b/1765290000000.jpg';
    get diagnostics n = row_count;
    insert into tests.photo_results values (2, 'Interdit : supprimer la photo d''un autre', n = 0, n || ' supprimée(s)');
  exception when others then insert into tests.photo_results values (2, 'Interdit : supprimer la photo d''un autre', true, 'refusé : ' || sqlerrm); end;

  begin
    insert into storage.objects (bucket_id, name, owner) values ('avatars', '00000000-0000-4000-8000-00000000000c/1765290000002.jpg', '00000000-0000-4000-8000-00000000000c');
    insert into tests.photo_results values (3, 'Autorisé : déposer sa propre photo', true, 'ok');
  exception when others then insert into tests.photo_results values (3, 'Autorisé : déposer sa propre photo', false, sqlerrm); end;

  begin
    update public.profiles set avatar_url = '00000000-0000-4000-8000-00000000000b/1765290000000.jpg' where id = '00000000-0000-4000-8000-00000000000c';
    insert into tests.photo_results values (4, 'Interdit : prendre la photo d''un autre comme avatar', false, 'accepté !');
  exception when others then insert into tests.photo_results values (4, 'Interdit : prendre la photo d''un autre comme avatar', true, 'refusé : ' || sqlerrm); end;

  update public.profiles set avatar_url = '00000000-0000-4000-8000-00000000000c/1765290000002.jpg' where id = '00000000-0000-4000-8000-00000000000c';
  get diagnostics n = row_count;
  insert into tests.photo_results values (5, 'Autorisé : choisir sa propre photo comme avatar', n = 1, n || ' ligne modifiée');

  select count(*) into n from storage.objects where bucket_id = 'avatars' and name like '00000000-0000-4000-8000-00000000000%';
  insert into tests.photo_results values (6, 'Autorisé : un membre voit les photos des membres', n = 2, n || ' visible(s)');
end $$;
reset role;

set role anon;
select set_config('request.jwt.claims', '{"role": "anon"}', false);
do $$
declare n int;
begin
  select count(*) into n from storage.objects where bucket_id = 'avatars';
  insert into tests.photo_results values (7, 'Visiteur non connecté : ne voit aucune photo', n = 0, n || ' visible(s)');
exception when others then insert into tests.photo_results values (7, 'Visiteur non connecté : ne voit aucune photo', true, 'refusé : ' || sqlerrm);
end $$;
reset role;
select set_config('request.jwt.claims', '', false);

delete from storage.objects where bucket_id = 'avatars' and name like '00000000-0000-4000-8000-00000000000%';
delete from auth.users where email like '%@example.invalid';
select n, ok, test, detail from tests.photo_results order by n;
