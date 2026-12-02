-- WatchMAN infra-level DB init (NOT schema). Runs from docker-entrypoint-initdb.d
-- (compose) / the supabase-db-init ConfigMap (k8s) on first cluster start, i.e.
-- BEFORE supabase/migrations. Everything else (wm_ops.heartbeat, pg_cron job,
-- GRANT pg_monitor, extensions) is owned by supabase/migrations
-- (20261202000200_v1_1_schema.sql §9) so there is exactly one source of truth.
--
-- Only job here: make sure the postgres-exporter login role exists and carries the
-- password from the environment (migrations never see secrets).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wm_metrics') THEN
    CREATE ROLE wm_metrics LOGIN;
  END IF;
END $$;
\set pgpass `echo "${WM_METRICS_PASSWORD:-$POSTGRES_PASSWORD}"`
ALTER ROLE wm_metrics WITH LOGIN PASSWORD :'pgpass';
