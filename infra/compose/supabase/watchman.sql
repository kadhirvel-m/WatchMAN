-- WatchMAN infra-level bootstrap (not schema; schema lives in supabase/migrations).
-- Least-privilege read-only role for postgres-exporter.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wm_metrics') THEN
    CREATE ROLE wm_metrics LOGIN;
  END IF;
END $$;
GRANT pg_monitor TO wm_metrics;
\set pgpass `echo "$POSTGRES_PASSWORD"`
ALTER ROLE wm_metrics WITH PASSWORD :'pgpass';
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- Ops heartbeat: one row updated every minute by pg_cron. The nightly restore test reads it
-- to prove the restored database is within the 15-minute RPO (infra/k8s/images/postgres/restore-verify.sh).
CREATE SCHEMA IF NOT EXISTS wm_ops;
CREATE TABLE IF NOT EXISTS wm_ops.heartbeat (id int PRIMARY KEY DEFAULT 1 CHECK (id = 1), beat_at timestamptz NOT NULL);
REVOKE ALL ON SCHEMA wm_ops FROM PUBLIC;
GRANT USAGE ON SCHEMA wm_ops TO wm_metrics;
GRANT SELECT ON wm_ops.heartbeat TO wm_metrics;
CREATE EXTENSION IF NOT EXISTS pg_cron;
SELECT cron.schedule('wm-ops-heartbeat', '* * * * *',
  $$INSERT INTO wm_ops.heartbeat (id, beat_at) VALUES (1, now()) ON CONFLICT (id) DO UPDATE SET beat_at = excluded.beat_at$$);
