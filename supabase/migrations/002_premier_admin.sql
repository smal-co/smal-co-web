-- =====================================================================
--  SMAL & CO · Migration 002 : nommer le premier administrateur
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-dev, puis smal-prod), APRÈS avoir
--  créé ton propre compte dans Supabase → Authentication → Users.
--  Remplace l'adresse ci-dessous dans l'éditeur SQL, sans l'enregistrer
--  dans ce fichier (le dépôt GitHub est public).
--  Les administrateurs suivants seront nommés depuis l'appli.
-- =====================================================================
begin;

update public.profiles
   set account_status = 'active', first_name = 'Matthieu', last_name = 'Bruno'
 where id = (select id from auth.users where email = 'REMPLACE_PAR_TON_ADRESSE');

insert into public.user_roles (user_id)
select id from auth.users where email = 'REMPLACE_PAR_TON_ADRESSE';

commit;

-- Doit afficher une ligne : ton prénom, « active », admin = true.
select p.first_name, p.account_status, exists (select 1 from public.user_roles r where r.user_id = p.id) as admin
  from public.profiles p join auth.users u on u.id = p.id
 where u.email = 'REMPLACE_PAR_TON_ADRESSE';
