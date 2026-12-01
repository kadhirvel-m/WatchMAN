-- =============================================================================
-- WatchMAN 0001 — foundation: extensions, schemas, enums, utility functions
-- Works on Supabase Cloud (dev) and self-hosted Supabase (prod).
-- Conventions:
--   * application tables live in `public` (exposed through PostgREST with RLS)
--   * helper / security functions live in `wm` (NOT exposed via PostgREST)
--   * extensions live in `extensions` (Supabase convention)
--   * every timestamp is timestamptz (UTC); money is bigint paise
-- =============================================================================

create schema if not exists extensions;
create schema if not exists wm;

create extension if not exists pgcrypto with schema extensions;
create extension if not exists vector   with schema extensions;
create extension if not exists pg_trgm  with schema extensions;
create extension if not exists btree_gist with schema extensions;

comment on schema wm is 'WatchMAN private helpers (RBAC, retention, crypto, partition maintenance). Not exposed through PostgREST.';

revoke all on schema wm from public;
grant usage on schema wm to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Enums (stable vocabularies from contracts/README.md)
-- ---------------------------------------------------------------------------
create type public.severity          as enum ('info','low','medium','high','critical');
create type public.scope_type        as enum ('global','dealer','tenant','site');
create type public.vertical          as enum ('jewellery','logistics','both');
create type public.tenant_status     as enum ('onboarding','shadow','active','grace','read_only','paused','cancelled');
create type public.camera_status     as enum ('unknown','online','degraded','offline','tampered','auth_failed','unreachable');
create type public.camera_kind       as enum ('general','entrance','counter_overhead','safe','anpr','dock','gate','perimeter','workshop','ptz');
create type public.verification_status as enum ('verified','rejected','skipped','pending','unverified');
create type public.alert_status      as enum ('open','acknowledged','escalated','resolved','false_alarm','suppressed','expired');
create type public.alert_channel     as enum ('whatsapp','sms','voice','push','email','web');
create type public.delivery_status   as enum ('queued','sent','delivered','read','failed');
create type public.ack_action        as enum ('ack','false_alarm','real_incident','escalate');
create type public.ack_via           as enum ('whatsapp','web','mobile','api');
create type public.locale            as enum ('en','ta');
create type public.clip_status       as enum ('requested','ok','partial','failed','purged');
create type public.clip_quality      as enum ('main','sub');
create type public.consent_status    as enum ('granted','withdrawn','expired');
create type public.data_request_type as enum ('access','export','correction','erasure','nomination','grievance');
create type public.data_request_status as enum ('received','verifying','in_progress','on_hold_legal','completed','rejected','cancelled');
create type public.subscription_status as enum ('trialing','active','past_due','grace','read_only','paused','cancelled','expired');
create type public.invoice_status    as enum ('draft','issued','paid','partially_paid','void','overdue','written_off');
create type public.payment_status    as enum ('created','authorized','captured','failed','refunded','partially_refunded');
create type public.emergency_action  as enum ('mute','pause_analysis','force_escalate','lockdown','panic');
create type public.incident_status   as enum ('open','investigating','identified','monitoring','resolved','closed');
create type public.ticket_status     as enum ('open','pending_customer','pending_internal','resolved','closed');
create type public.priority          as enum ('p1','p2','p3','p4');
create type public.ai_task           as enum ('verify','assistant','caption','embed','summary','transcribe','translate','tts');
create type public.chat_role         as enum ('user','assistant','system','tool');
create type public.integration_kind  as enum ('jewellery_erp','logistics_erp','eway_bill','vahan','csv_import','webhook','tally','custom_api');
create type public.run_status        as enum ('queued','running','succeeded','partial','failed','cancelled');

-- ---------------------------------------------------------------------------
-- Utility functions
-- ---------------------------------------------------------------------------

-- updated_at maintenance
create or replace function wm.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- E.164 validator (+ then 8..15 digits, first digit non-zero)
create or replace function wm.is_e164(p text) returns boolean
language sql immutable parallel safe as $$
  select p is null or p ~ '^\+[1-9][0-9]{7,14}$'
$$;

-- Mask a phone number to its last 4 digits: +91******1234
create or replace function wm.mask_phone(p text) returns text
language sql immutable parallel safe as $$
  select case
    when p is null then null
    when length(p) <= 4 then '****'
    else left(p, 3) || repeat('*', greatest(length(p) - 7, 0)) || right(p, 4)
  end
$$;

-- Indian GSTIN format (15 chars: 2 state digits, PAN(10), entity, 'Z', checksum)
create or replace function wm.is_gstin(p text) returns boolean
language sql immutable parallel safe as $$
  select p is null or p ~ '^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'
$$;

-- Convenience: attach the updated_at trigger to a table
create or replace function wm.add_updated_at_trigger(p_table regclass) returns void
language plpgsql as $$
begin
  execute format('create trigger trg_%s_updated_at before update on %s for each row execute function wm.touch_updated_at()',
                 replace(p_table::text, '.', '_'), p_table);
end $$;

-- UUIDv7 generator (time-ordered); used as default for events/alerts when the
-- producer did not supply one. Producers SHOULD send their own UUIDv7.
create or replace function wm.uuid_v7() returns uuid
language plpgsql volatile parallel safe as $$
declare
  ts_ms bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  b bytea := extensions.gen_random_bytes(16);
begin
  b := set_byte(b, 0, ((ts_ms >> 40) & 255)::int);
  b := set_byte(b, 1, ((ts_ms >> 32) & 255)::int);
  b := set_byte(b, 2, ((ts_ms >> 24) & 255)::int);
  b := set_byte(b, 3, ((ts_ms >> 16) & 255)::int);
  b := set_byte(b, 4, ((ts_ms >> 8) & 255)::int);
  b := set_byte(b, 5, (ts_ms & 255)::int);
  b := set_byte(b, 6, ((get_byte(b, 6) & 15) | 112));   -- version 7
  b := set_byte(b, 8, ((get_byte(b, 8) & 63) | 128));   -- variant 10
  return encode(b, 'hex')::uuid;
end $$;

grant execute on function wm.mask_phone(text), wm.is_e164(text), wm.is_gstin(text), wm.uuid_v7() to authenticated, service_role;
