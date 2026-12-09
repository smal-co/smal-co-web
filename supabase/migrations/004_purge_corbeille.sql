-- =====================================================================
--  SMAL & CO · Migration 004 : vidage automatique de la corbeille
-- =====================================================================
--  À exécuter UNE FOIS par projet (smal-co-dev, puis smal-co-prod).
--  Chaque nuit à 3 h (heure UTC), les courses mises à la corbeille depuis
--  plus de 30 jours sont effacées définitivement, avec leurs réponses.
--  Le site cache déjà ces courses au-delà de 30 jours : ceci libère la base.
-- =====================================================================
create extension if not exists pg_cron;

select cron.schedule(
  'smal-purge-corbeille',
  '0 3 * * *',
  $$delete from public.events where deleted_at < now() - interval '30 days'$$
);

-- Vérification : une ligne « smal-purge-corbeille » doit apparaître.
select jobname, schedule, command from cron.job where jobname = 'smal-purge-corbeille';
