-- =====================================================================
--  SMAL & CO · Migration 003 : photos de profil
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev, puis smal-co-prod).
--  - Espace de stockage « avatars » PRIVÉ : seules les personnes connectées
--    avec un compte actif voient les photos (pas de lien public).
--  - Chacun range sa photo dans son propre dossier <id du compte>/… ;
--    un administrateur peut agir sur toutes.
--  - profiles.avatar_url contient désormais le chemin du fichier
--    (ex. 5f0c…/1765290000000.jpg), plus une adresse web.
-- =====================================================================
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', false, 307200, array['image/jpeg', 'image/webp']);  -- 300 Ko max (le site réduit la photo avant envoi)

create policy smal_avatars_select on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and public.is_member());
create policy smal_avatars_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and public.is_member()
    and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin()));
create policy smal_avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and public.is_member()
    and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin()))
  with check (bucket_id = 'avatars' and public.is_member()
    and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin()));
create policy smal_avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and public.is_member()
    and ((storage.foldername(name))[1] = (select auth.uid())::text or public.is_admin()));

-- La photo d'un profil est forcément rangée dans le dossier de ce profil.
alter table public.profiles drop constraint profiles_avatar_url_check;
alter table public.profiles add constraint profiles_avatar_url_check
  check (avatar_url ~ '^[0-9a-f-]{36}/[0-9]{10,16}\.(jpg|webp)$' and split_part(avatar_url, '/', 1) = id::text);

commit;
