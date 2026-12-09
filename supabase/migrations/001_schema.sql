-- =====================================================================
--  SMAL & CO · Team Calendar · Migration 001 : tables, sécurité (RLS)
-- =====================================================================
--  À exécuter UNE FOIS par projet, dans Supabase → SQL Editor :
--  d'abord smal-dev, puis smal-prod une fois les tests validés.
--  Tout le script passe d'un bloc (BEGIN … COMMIT) : en cas d'erreur, rien
--  n'est créé et on peut le relancer après correction.
--
--  Principes :
--  - Toute règle importante est appliquée ICI (RLS + déclencheurs), jamais
--    seulement dans le site.
--  - Seuls les comptes « actifs » voient les données (is_member()).
--  - Un compte créé est « en attente » : un administrateur l'active.
--  - Les champs réservés (nom, statut du compte, créateur d'une course)
--    sont protégés par des déclencheurs.
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text not null check (char_length(first_name) between 1 and 40),
  last_name text check (char_length(last_name) <= 60),
  avatar_url text check (avatar_url ~ '^https://'),
  primary_discipline text check (primary_discipline in ('cyclisme', 'trail', 'course', 'multisport')),
  secondary_disciplines text[] not null default '{}'
    check (secondary_disciplines <@ array['cyclisme', 'trail', 'course', 'multisport']),
  bio text check (char_length(bio) <= 500),
  location text check (char_length(location) <= 60),
  joined_on date,
  account_status text not null default 'pending' check (account_status in ('pending', 'active', 'suspended')),
  legacy_membre_id integer unique,          -- id de l'ancien prénom (base D1), pour la migration
  notification_prefs jsonb not null default
    '{"courses": true, "participations": true, "modifications": true, "rappels": true, "infos": true}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Une ligne = un administrateur. Les autres comptes sont membres.
create table public.user_roles (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  role text not null default 'admin' check (role = 'admin'),
  granted_by uuid references public.profiles (id) on delete set null,
  granted_at timestamptz not null default now()
);

create table public.events (
  id uuid primary key default gen_random_uuid(),
  legacy_id text unique,                    -- id de l'ancienne course (base D1)
  pole text not null check (pole in ('velo', 'trail')),
  title text not null check (char_length(title) between 1 and 80),
  event_date date not null,
  end_date date,
  start_time time,
  location text check (char_length(location) <= 80),
  distance_km numeric(6, 1) check (distance_km > 0),
  elevation_gain_m integer check (elevation_gain_m >= 0),
  organizer text check (char_length(organizer) <= 80),
  website_url text check (char_length(website_url) <= 300 and website_url ~ '^https://[^\s"''<>]+$'),
  registration_url text check (char_length(registration_url) <= 300 and registration_url ~ '^https://[^\s"''<>]+$'),
  registration_deadline date,
  category text check (char_length(category) <= 80),
  team_entry boolean not null default false,
  min_riders smallint check (min_riders between 1 and 30),
  staff_needed boolean not null default false,
  staff_roles text check (char_length(staff_roles) <= 120),
  description text check (char_length(description) <= 1000),
  image_url text check (image_url ~ '^https://'),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  legacy_creator text,                      -- prénom du créateur pour les anciennes courses
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null,
  updated_at timestamptz not null default now(),
  deleted_by uuid references public.profiles (id) on delete set null,
  deleted_at timestamptz,                   -- rempli = dans la corbeille
  check (end_date is null or end_date >= event_date)
);
create index events_date on public.events (event_date) where deleted_at is null;

-- Une ligne par course et par membre (une course n'existe qu'une fois).
create table public.event_participants (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  status text not null check (status in ('partant', 'inscrit', 'peut-etre', 'pas-dispo')),
  staff_available boolean not null default false,
  carpool text not null default '' check (carpool in ('', 'propose', 'cherche')),
  carpool_seats smallint not null default 0 check (carpool_seats between 0 and 8),
  carpool_city text check (char_length(carpool_city) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, user_id),
  check (status <> 'pas-dispo' or carpool = '')   -- pas de covoiturage si on ne vient pas
);
create index event_participants_user on public.event_participants (user_id);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_user_id uuid not null references public.profiles (id) on delete cascade,
  actor_user_id uuid references public.profiles (id) on delete set null,
  event_id uuid references public.events (id) on delete set null,
  notification_type text not null
    check (notification_type in ('course', 'participation', 'modification', 'annulation', 'rappel', 'info')),
  title text not null check (char_length(title) <= 120),
  message text not null check (char_length(message) <= 500),
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);
create index notifications_recipient on public.notifications (recipient_user_id, created_at desc);

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  subscription_endpoint text not null unique check (subscription_endpoint ~ '^https://'),
  subscription_keys jsonb not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Demandes d'inscription : déposées par une fonction serveur (anti-robot),
-- jamais directement depuis le navigateur.
create table public.membership_requests (
  id uuid primary key default gen_random_uuid(),
  email text not null check (char_length(email) <= 200 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  first_name text not null check (char_length(first_name) between 1 and 40),
  last_name text check (char_length(last_name) <= 60),
  message text check (char_length(message) <= 500),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  reviewed_by uuid references public.profiles (id) on delete set null
);
create unique index membership_requests_pending on public.membership_requests (lower(email)) where status = 'pending';

-- Historique des actions (suite du « journal » actuel), réservé aux admins.
create table public.activity_log (
  id bigint generated always as identity primary key,
  ts timestamptz not null default now(),
  actor_id uuid,
  actor_name text not null,
  action text not null,
  event_id uuid,
  detail text
);
create index activity_log_ts on public.activity_log (ts);


-- ---------------------------------------------------------------------
-- 2. Qui est qui (utilisées par toutes les règles)
-- SECURITY DEFINER : lisent les tables sans repasser par leurs propres
-- règles (sinon boucle infinie).
-- ---------------------------------------------------------------------
create function public.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = auth.uid() and account_status = 'active');
$$;

create function public.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.user_roles r join public.profiles p on p.id = r.user_id
    where r.user_id = auth.uid() and p.account_status = 'active'
  );
$$;


-- ---------------------------------------------------------------------
-- 3. Déclencheurs
-- current_user = 'authenticated' : la requête vient du site (un membre).
-- Le serveur (service_role) et la console (postgres) ne sont pas bridés.
-- ---------------------------------------------------------------------

-- Nouveau compte (invitation) -> profil « en attente », prénom/nom repris de l'invitation.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, first_name, last_name)
  values (new.id,
          coalesce(nullif(left(trim(new.raw_user_meta_data ->> 'first_name'), 40), ''), 'Membre'),
          nullif(left(trim(new.raw_user_meta_data ->> 'last_name'), 60), ''));
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Profils : un membre ne change ni son nom, ni le statut de son compte.
create function public.profiles_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' and not public.is_admin() and (
       new.id is distinct from old.id
    or new.first_name is distinct from old.first_name
    or new.last_name is distinct from old.last_name
    or new.account_status is distinct from old.account_status
    or new.legacy_membre_id is distinct from old.legacy_membre_id
    or new.created_at is distinct from old.created_at) then
    raise exception 'Ce champ ne peut être modifié que par un administrateur.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;
create trigger profiles_guard before update on public.profiles
  for each row execute function public.profiles_guard();

-- Courses : le créateur est toujours la personne connectée, et ne change jamais.
create function public.events_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if current_user = 'authenticated' then
    if tg_op = 'INSERT' then
      new.created_by := auth.uid();
      new.created_at := now();
      new.legacy_id := null;
      new.legacy_creator := null;
      new.deleted_at := null;
    elsif new.created_by is distinct from old.created_by
       or new.created_at is distinct from old.created_at
       or new.legacy_id is distinct from old.legacy_id
       or new.legacy_creator is distinct from old.legacy_creator then
      raise exception 'Le créateur d''une course ne peut pas être modifié.' using errcode = '42501';
    end if;
  end if;
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  if new.deleted_at is null then
    new.deleted_by := null;
  elsif tg_op = 'UPDATE' and current_user = 'authenticated' then
    if old.deleted_at is null then        -- envoi à la corbeille : date et auteur fixés ici
      new.deleted_at := now();
      new.deleted_by := auth.uid();
    else                                  -- déjà dans la corbeille : rien ne change
      new.deleted_at := old.deleted_at;
      new.deleted_by := old.deleted_by;
    end if;
  end if;
  return new;
end $$;
create trigger events_guard before insert or update on public.events
  for each row execute function public.events_guard();

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger event_participants_touch before update on public.event_participants
  for each row execute function public.touch_updated_at();
create trigger push_subscriptions_touch before update on public.push_subscriptions
  for each row execute function public.touch_updated_at();

-- Historique : qui a créé, modifié, supprimé, restauré, répondu.
-- shortcut: le détail d'une modification n'indique pas les champs changés ; à ajouter si les admins en ont besoin.
create function public.log_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_action text; v_event uuid; v_detail text; v_name text;
begin
  select first_name into v_name from public.profiles where id = auth.uid();
  if tg_table_name = 'events' then
    v_event := new.id;
    v_action := case
      when tg_op = 'INSERT' then 'creation'
      when old.deleted_at is null and new.deleted_at is not null then 'suppression'
      when old.deleted_at is not null and new.deleted_at is null then 'restauration'
      else 'modification' end;
    v_detail := new.title || ' · ' || new.event_date;
  else
    v_event := new.event_id;
    v_action := 'reponse';
    v_detail := new.status
      || case when new.staff_available then ' + staff' else '' end
      || case when new.carpool <> '' then ' · covoit ' || new.carpool else '' end;
  end if;
  insert into public.activity_log (actor_id, actor_name, action, event_id, detail)
  values (auth.uid(), coalesce(v_name, 'serveur'), v_action, v_event, left(v_detail, 500));
  return null;
end $$;
create trigger events_log after insert or update on public.events
  for each row execute function public.log_activity();
create trigger event_participants_log after insert or update on public.event_participants
  for each row execute function public.log_activity();


-- ---------------------------------------------------------------------
-- 4. Droits de base : le visiteur non connecté (anon) n'a accès à rien.
-- ---------------------------------------------------------------------
revoke all on public.profiles, public.user_roles, public.events, public.event_participants,
  public.notifications, public.push_subscriptions, public.membership_requests, public.activity_log
  from anon;
-- Notifications : créées par le serveur ; le membre ne peut changer que « lu / non lu ».
revoke insert, update on public.notifications from authenticated;
grant update (is_read) on public.notifications to authenticated;
revoke insert, update, delete on public.activity_log from authenticated;
revoke insert on public.membership_requests from authenticated;


-- ---------------------------------------------------------------------
-- 5. Règles RLS (Row Level Security)
-- ---------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.user_roles enable row level security;
alter table public.events enable row level security;
alter table public.event_participants enable row level security;
alter table public.notifications enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.membership_requests enable row level security;
alter table public.activity_log enable row level security;

-- Profils : les membres actifs voient tout le monde ; chacun voit au moins le sien
-- (pour savoir que son compte est en attente). On modifie le sien ; l'admin tous.
create policy profiles_select on public.profiles for select to authenticated
  using (public.is_member() or id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated
  using ((id = (select auth.uid()) and public.is_member()) or public.is_admin())
  with check ((id = (select auth.uid()) and public.is_member()) or public.is_admin());

-- Rôles : visibles par les membres ; seul un admin nomme ou retire un admin.
create policy user_roles_select on public.user_roles for select to authenticated
  using (public.is_member());
create policy user_roles_insert on public.user_roles for insert to authenticated
  with check (public.is_admin());
create policy user_roles_delete on public.user_roles for delete to authenticated
  using (public.is_admin());

-- Courses : tout membre voit tout (corbeille comprise) et peut en ajouter ;
-- seul le créateur ou un admin modifie / envoie à la corbeille ; suppression définitive : admin.
create policy events_select on public.events for select to authenticated
  using (public.is_member());
create policy events_insert on public.events for insert to authenticated
  with check (public.is_member() and created_by = (select auth.uid()));
create policy events_update on public.events for update to authenticated
  using (public.is_member() and (created_by = (select auth.uid()) or public.is_admin()))
  with check (public.is_member() and (created_by = (select auth.uid()) or public.is_admin()));
create policy events_delete on public.events for delete to authenticated
  using (public.is_admin());

-- Participations : tout membre les voit ; chacun ne gère que la sienne,
-- et seulement sur une course qui n'est pas dans la corbeille.
create policy participants_select on public.event_participants for select to authenticated
  using (public.is_member());
create policy participants_insert on public.event_participants for insert to authenticated
  with check (user_id = (select auth.uid()) and public.is_member()
    and exists (select 1 from public.events e where e.id = event_participants.event_id and e.deleted_at is null));
create policy participants_update on public.event_participants for update to authenticated
  using (user_id = (select auth.uid()) and public.is_member())
  with check (user_id = (select auth.uid()) and public.is_member()
    and exists (select 1 from public.events e where e.id = event_participants.event_id and e.deleted_at is null));
create policy participants_delete on public.event_participants for delete to authenticated
  using (user_id = (select auth.uid()) and public.is_member());

-- Notifications : chacun ne voit, marque comme lues et supprime que les siennes.
create policy notifications_select on public.notifications for select to authenticated
  using (recipient_user_id = (select auth.uid()));
create policy notifications_update on public.notifications for update to authenticated
  using (recipient_user_id = (select auth.uid()))
  with check (recipient_user_id = (select auth.uid()));
create policy notifications_delete on public.notifications for delete to authenticated
  using (recipient_user_id = (select auth.uid()));

-- Abonnements push : chacun ne gère que les siens.
create policy push_own on public.push_subscriptions for all to authenticated
  using (user_id = (select auth.uid()) and public.is_member())
  with check (user_id = (select auth.uid()) and public.is_member());

-- Demandes d'inscription et historique : administrateurs seulement.
create policy requests_admin_select on public.membership_requests for select to authenticated
  using (public.is_admin());
create policy requests_admin_update on public.membership_requests for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy requests_admin_delete on public.membership_requests for delete to authenticated
  using (public.is_admin());
create policy activity_admin_select on public.activity_log for select to authenticated
  using (public.is_admin());


-- ---------------------------------------------------------------------
-- 6. Temps réel : ces tables envoient leurs changements aux appareils
-- connectés (en respectant les règles RLS ci-dessus).
-- ---------------------------------------------------------------------
alter publication supabase_realtime add table public.events, public.event_participants, public.notifications;

commit;
