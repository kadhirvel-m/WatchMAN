-- =============================================================================
-- WatchMAN 0017 — contract v1.1 resolution R6 (database additions).
-- Forward-only. Earlier migrations are not edited; functions are replaced with
-- CREATE OR REPLACE and constraints are swapped explicitly.
--   1. alert_acks: 'resolve' semantics + RLS guard (resolve needs alert:manage, via=system is service-only)
--   2. push_subscriptions (+ RLS: own rows only)
--   3. public.vision_staff_face_templates(p_tenant_id)  (service_role only)
--   4. feature_flags model_pin:<model_name> convention (+ check constraints, wm.model_pin())
--   5. storage bucket 'assistant' (+ policies)
--   6. tenant hard delete: config_versions trigger fix, legal-hold guard
--   7. recorders.clock_offset_ms / camera health: operational columns no longer
--      bump config_version, snapshot config_versions or write audit rows
--   8. evidence_packs.signature: HMAC-SHA256 (comment + format check)
--   9. wm_ops.heartbeat + wm_metrics role (moved from infra bootstrap SQL)
--  10. realtime publication: alerts + camera_health (publish_via_partition_root)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Alert acks: resolve
-- ---------------------------------------------------------------------------
create or replace function wm.apply_alert_ack() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a public.alerts;
begin
  select * into a from public.alerts where id = new.alert_id for update;
  if a.tenant_id is distinct from new.tenant_id then
    raise exception 'ack tenant does not match alert tenant' using errcode = 'check_violation';
  end if;
  update public.alerts set
    status = case new.action
               when 'ack' then case when status in ('open','escalated') then 'acknowledged'::public.alert_status else status end
               when 'real_incident' then case when status in ('open','escalated') then 'acknowledged'::public.alert_status else status end
               when 'false_alarm' then 'false_alarm'::public.alert_status
               when 'escalate' then 'escalated'::public.alert_status
               -- resolve closes open / escalated / acknowledged alerts; a false-alarm verdict is kept
               when 'resolve' then case when status in ('open','escalated','acknowledged') then 'resolved'::public.alert_status else status end
             end,
    -- resolve (incl. auto-resolve via=system) is not an acknowledgement: ack latency metrics stay honest
    acknowledged_at = coalesce(acknowledged_at, case when new.action not in ('escalate','resolve') then new.at end),
    acknowledged_by = coalesce(acknowledged_by, case when new.action not in ('escalate','resolve') then new.user_id end),
    resolved_at = case when new.action = 'resolve' then coalesce(resolved_at, new.at) else resolved_at end,
    resolved_by = case when new.action = 'resolve' then coalesce(resolved_by, new.user_id) else resolved_by end,
    next_escalation_at = case when new.action = 'escalate' then now() else null end
  where id = new.alert_id;
  if a.event_id is not null and new.action in ('ack','false_alarm','real_incident') then
    update public.events set feedback = case new.action when 'ack' then 'ok' else new.action::text end
     where id = a.event_id and started_at = a.event_started_at;
  end if;
  return new;
end $$;

-- End users: 'resolve' requires alert:manage on the alert's tenant/site, and
-- via='system' is reserved for services (service_role bypasses RLS).
create policy alert_acks_insert_guard on public.alert_acks as restrictive for insert to authenticated
  with check (via <> 'system'
              and (action <> 'resolve'
                   or exists (select 1 from public.alerts p where p.id = alert_id
                                and ((select wm.has_global('alert:manage'))
                                     or p.tenant_id = any ((select wm.tenants_with('alert:manage'))::uuid[])
                                     or p.site_id = any ((select wm.sites_with('alert:manage'))::uuid[])))));

-- ---------------------------------------------------------------------------
-- 2. Push subscriptions (R3: the notifier resolves push targets from here)
-- ---------------------------------------------------------------------------
create table public.push_subscriptions (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  user_id       uuid not null references public.profiles(id) on delete cascade,
  platform      text not null check (platform in ('expo','fcm','apns','webpush')),
  token         text not null check (length(token) between 8 and 4096),
  keys          jsonb not null default '{}'::jsonb check (jsonb_typeof(keys) = 'object'),
  device_label  text check (device_label is null or length(device_label) <= 120),
  app_version   text check (app_version is null or length(app_version) <= 40),
  locale        public.locale not null default 'ta',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  revoked_at    timestamptz,
  constraint push_subscriptions_webpush_shape check (
    platform <> 'webpush' or (token ~ '^https://' and keys ? 'p256dh' and keys ? 'auth')),
  constraint push_subscriptions_native_no_keys check (platform = 'webpush' or keys = '{}'::jsonb)
);
comment on table public.push_subscriptions is
  'R6: device push targets. token = Expo push token, FCM registration token, APNs device token, or the Web Push endpoint URL (keys = {p256dh, auth}). '
  'One active row per (platform, token): a device that changes user is re-pointed by the gateway (service role) upsert. '
  'Revoke (revoked_at) on logout or when the provider reports the token as unregistered.';
comment on column public.push_subscriptions.token is 'Expo/FCM/APNs token, or Web Push endpoint (https URL) when platform = webpush';
comment on column public.push_subscriptions.keys is 'Web Push only: {"p256dh": base64url, "auth": base64url}; {} for native platforms';
create unique index push_subscriptions_active_token_uniq on public.push_subscriptions (platform, token) where revoked_at is null;
create index push_subscriptions_user_idx on public.push_subscriptions (user_id, tenant_id) where revoked_at is null;
create index push_subscriptions_tenant_idx on public.push_subscriptions (tenant_id, user_id);
select wm.add_updated_at_trigger('public.push_subscriptions');

alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon;
create policy push_subscriptions_select on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()) and tenant_id = any ((select wm.my_tenant_ids())::uuid[]));
create policy push_subscriptions_insert on public.push_subscriptions for insert to authenticated
  with check (user_id = (select auth.uid()) and tenant_id = any ((select wm.my_tenant_ids())::uuid[]));
create policy push_subscriptions_update on public.push_subscriptions for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()) and tenant_id = any ((select wm.my_tenant_ids())::uuid[]));
create policy push_subscriptions_delete on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- 3. Staff face templates for vision-worker (P10). Templates are encrypted by
--    the application (ADR-DB-03), so this RPC returns CIPHERTEXT only; the
--    vision-worker decrypts with the key named by key_id. Ciphertext is withheld
--    (null) when consent is not active, so a withdrawn / expired consent can
--    never be matched even if a template row still exists.
-- ---------------------------------------------------------------------------
create or replace function public.vision_staff_face_templates(p_tenant_id uuid)
returns table (
  staff_id       uuid,
  embedding      text,         -- base64(ciphertext incl. GCM tag); null when consent_active = false
  consent_active boolean,
  template_id    uuid,
  model          text,
  key_id         text,
  nonce          text,         -- base64 (12 bytes) or null when the nonce is embedded in the ciphertext
  algo           text,         -- aes-256-gcm | xchacha20-poly1305
  encrypted      boolean,      -- always true: embedding is never plaintext
  quality_score  real,
  enrolled_at    timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_tenant_id is null then
    raise exception 'p_tenant_id is required' using errcode = 'invalid_parameter_value';
  end if;
  return query
  select t.staff_id,
         case when x.active then encode(t.template_ciphertext, 'base64') end,
         x.active,
         t.id, t.model, t.key_id,
         case when x.active and t.nonce is not null then encode(t.nonce, 'base64') end,
         t.algo, true, t.quality_score, t.created_at
    from public.staff_face_templates t
    join public.staff s on s.id = t.staff_id and s.tenant_id = t.tenant_id
    join public.staff_consents c on c.id = t.consent_id and c.tenant_id = t.tenant_id
    cross join lateral (select (c.status = 'granted' and c.purpose = 'face_attendance'
                                and (c.expires_at is null or c.expires_at > now())
                                and s.active and s.deleted_at is null) as active) x
   where t.tenant_id = p_tenant_id
   order by t.staff_id, t.created_at;
end $$;
comment on function public.vision_staff_face_templates(uuid) is
  'R6 (service_role only): face templates of one tenant for vision-worker. embedding = base64 ciphertext (app-encrypted, see key_id/nonce/algo); '
  'null when consent is not active. Callers must skip rows with consent_active = false.';
revoke all on function public.vision_staff_face_templates(uuid) from public, anon, authenticated;
grant execute on function public.vision_staff_face_templates(uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 4. feature_flags: model_pin:<model_name> -> value {"version": "<model version>"}
--    A pin is honoured only while enabled and not expired; site > tenant > global.
-- ---------------------------------------------------------------------------
alter table public.feature_flags drop constraint feature_flags_key_check;
alter table public.feature_flags add constraint feature_flags_key_check
  check (key ~ '^[a-z0-9_.-]{2,100}$' or key ~ '^model_pin:[a-z0-9][a-z0-9_.-]{0,89}$');
alter table public.feature_flags add constraint feature_flags_model_pin_value
  check (not starts_with(key, 'model_pin:')
         or (jsonb_typeof(value) = 'object'
             and jsonb_typeof(value -> 'version') = 'string'
             and (value ->> 'version') ~ '^[A-Za-z0-9][A-Za-z0-9_.+-]{0,63}$'));
comment on column public.feature_flags.key is
  'Flag key. Plain flags: [a-z0-9_.-]. Model pins: model_pin:<model_name> (e.g. model_pin:detector-general) with value {"version":"1.2.0"}; '
  'used for one-click model rollback (vision-worker / ml registry).';
comment on column public.feature_flags.value is
  'Optional payload. model_pin:* rows require {"version": "<semver or tag>"}.';

create or replace function wm.model_pin(p_model text, p_tenant_id uuid default null, p_site_id uuid default null)
returns text
language sql stable security definer set search_path = '' as $$
  select f.value ->> 'version' from public.feature_flags f
   where f.key = 'model_pin:' || p_model and f.enabled
     and (f.expires_at is null or f.expires_at > now())
     and (f.tenant_id is null or f.tenant_id = p_tenant_id)
     and (f.site_id is null or f.site_id = p_site_id)
   order by (f.site_id is not null) desc, (f.tenant_id is not null) desc
   limit 1
$$;
grant execute on function wm.model_pin(text, uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Storage bucket 'assistant' (R4 audio replies, generated media)
--    assistant/<tenant_id>/assistant/<conversation_id>/<message_id>.<ext>
--    (snapshots/<tenant_id>/<site_id>/<camera_id>/<yyyy>/<mm>/<dd>/<event_id>.jpg unchanged)
--    Written only by services; the conversation's user, or holders of
--    conversation:read on the tenant, may read.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('assistant','assistant',false, 20971520,
   array['audio/wav','audio/x-wav','audio/ogg','audio/mpeg','audio/mp4','audio/aac','audio/webm','image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create or replace function wm.can_read_assistant_object(p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select wm.path_uuid(p_name, 1) is not null and wm.path_seg(p_name, 2) = 'assistant' and (
       wm.has_global('conversation:read')
    or wm.path_uuid(p_name, 1) = any (wm.tenants_with('conversation:read'))
    or exists (select 1 from public.conversations c
                where c.id = wm.path_uuid(p_name, 3) and c.tenant_id = wm.path_uuid(p_name, 1)
                  and c.user_id = (select auth.uid())
                  and c.tenant_id = any (wm.my_tenant_ids())))
$$;
grant execute on function wm.can_read_assistant_object(text) to authenticated, service_role;

create policy wm_assistant_read on storage.objects for select to authenticated
  using (bucket_id = 'assistant' and wm.can_read_assistant_object(name));

-- ---------------------------------------------------------------------------
-- 6. Tenant hard delete
--    config_versions.tenant_id is ON DELETE CASCADE, but the snapshot trigger on
--    sites / cameras / zones / ... re-inserted a config_versions row for the
--    tenant being cascade-deleted, which violated the FK and blocked the delete.
--    Also: no snapshot (or audit) for purely operational column changes.
-- ---------------------------------------------------------------------------
create or replace function wm.capture_config_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb; v_site uuid; v_tenant uuid;
  v_ops text[] := case when tg_table_name in ('cameras','recorders')
                       then array['updated_at','config_version','status','status_reason','last_frame_at','last_seen_at',
                                  'auth_failures','clock_offset_ms']
                       else array['updated_at'] end;
begin
  if tg_op = 'UPDATE' and (to_jsonb(new) - v_ops) = (to_jsonb(old) - v_ops) then
    return new;                         -- health / heartbeat writes are not configuration
  end if;
  r := to_jsonb(coalesce(new, old)) - 'credential_secret_id';
  v_tenant := (r ->> 'tenant_id')::uuid;
  if tg_op = 'DELETE' and not exists (select 1 from public.tenants t where t.id = v_tenant) then
    return old;                         -- tenant hard delete cascade: nothing to version
  end if;
  v_site := case when tg_table_name = 'sites' then (r ->> 'id')::uuid else nullif(r ->> 'site_id', '')::uuid end;
  insert into public.config_versions (tenant_id, site_id, entity_type, entity_id, operation, snapshot, changed_by)
  values (v_tenant, v_site, tg_table_name, (r ->> 'id')::uuid, tg_op, r, (select auth.uid()));
  return coalesce(new, old);
end $$;

-- A tenant under an active legal hold cannot be hard-deleted (evidence preservation).
-- Note: invoices / payments / commissions keep ON DELETE RESTRICT on purpose (GST
-- record retention, CGST Act s.36: 72 months); offboarding = status 'cancelled'.
create or replace function wm.guard_tenant_hard_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.legal_holds h where h.tenant_id = old.id and h.released_at is null) then
    raise exception 'tenant % is under an active legal hold and cannot be deleted', old.id
      using errcode = 'integrity_constraint_violation';
  end if;
  return old;
end $$;
create trigger trg_tenants_guard_hard_delete before delete on public.tenants
  for each row execute function wm.guard_tenant_hard_delete();

-- ---------------------------------------------------------------------------
-- 7. Operational columns (stream-gateway health -> recorders.clock_offset_ms,
--    status, last_seen_at, ...) are written by services at high frequency:
--    they must not bump config_version (that triggers hot reloads) nor audit.
-- ---------------------------------------------------------------------------
create or replace function wm.bump_config_version() returns trigger
language plpgsql as $$
declare
  v_ops text[] := array['config_version','updated_at','status','status_reason','last_frame_at','last_seen_at',
                        'auth_failures','clock_offset_ms'];
begin
  if (to_jsonb(new) - v_ops) is distinct from (to_jsonb(old) - v_ops) then
    new.config_version := old.config_version + 1;
  end if;
  return new;
end $$;

create or replace function wm.audit_row_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb := to_jsonb(coalesce(new, old));
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_actor uuid := (select auth.uid());
  v_ignore text[] := case when tg_table_name in ('cameras','recorders')
                          then array['updated_at','config_version','status','status_reason','last_frame_at','last_seen_at',
                                     'auth_failures','clock_offset_ms']
                          else array['updated_at'] end;
begin
  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into v_changed
      from jsonb_object_keys(r) k
     where k <> all (v_ignore) and (r -> k) is distinct from (o -> k);
    if v_changed is null then return new; end if;
  end if;
  insert into public.audit_logs (tenant_id, site_id, actor_id, actor_type, action, resource_type, resource_id, details)
  values (
    case when tg_table_name = 'tenants' then (r ->> 'id')::uuid else nullif(r ->> 'tenant_id', '')::uuid end,
    case when tg_table_name = 'sites' then (r ->> 'id')::uuid else nullif(r ->> 'site_id', '')::uuid end,
    v_actor,
    case when v_actor is null then 'service' else 'user' end,
    tg_table_name || '.' || lower(tg_op),
    tg_table_name,
    coalesce(r ->> 'id', r ->> 'key', r ->> 'role_id'),
    jsonb_strip_nulls(jsonb_build_object(
      'changed', to_jsonb(v_changed),
      'scope_type', r ->> 'scope_type',
      'role_id', r ->> 'role_id',
      'user_id', r ->> 'user_id',
      'permission_key', r ->> 'permission_key',
      'status', r ->> 'status',
      'action', r ->> 'action',
      'enabled', r -> 'enabled'))
  );
  return coalesce(new, old);
end $$;

comment on column public.recorders.clock_offset_ms is
  'V07: DVR clock skew vs gateway (ms, recorder minus gateway). Written by the gateway health consumer from stream-gateway '
  'health.camera.pts_drift_ms (service_role). Operational column: does not bump config_version, snapshot or audit.';

-- ---------------------------------------------------------------------------
-- 8. Evidence pack signature = HMAC-SHA256 (gateway: "hmac-sha256:<hex>" over
--    the canonical manifest JSON, key named by signing_key_id). Ed25519 is on
--    the roadmap and will use the "ed25519:<base64>" form.
-- ---------------------------------------------------------------------------
comment on column public.evidence_packs.signature is
  'hmac-sha256:<64 hex> = HMAC-SHA256(key[signing_key_id], canonical manifest JSON). Future: ed25519:<base64 signature>.';
comment on column public.evidence_packs.signing_key_id is 'Id of the evidence signing key (gateway WM_EVIDENCE_* key ring); required with signature';
alter table public.evidence_packs add constraint evidence_packs_signature_format check (
  signature is null
  or (signing_key_id is not null
      and (signature ~ '^hmac-sha256:[0-9a-f]{64}$' or signature ~ '^ed25519:[A-Za-z0-9+/]{86}={0,2}$')));

-- ---------------------------------------------------------------------------
-- 9. Ops heartbeat + metrics role (moved from infra bootstrap SQL).
--    wm_ops.heartbeat: one row, updated every minute by pg_cron; the nightly
--    restore test reads it to prove RPO <= 15 min (infra restore-verify.sh).
--    wm_metrics: LOGIN role for postgres-exporter (pg_monitor). Its PASSWORD is
--    set by the infra bootstrap from the secret store, never in a migration.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'wm_metrics') then
    create role wm_metrics login;
  end if;
  begin
    grant pg_monitor to wm_metrics;
  exception when insufficient_privilege then
    raise notice 'cannot grant pg_monitor to wm_metrics here (%); grant it as a superuser', sqlerrm;
  end;
  begin
    alter role wm_metrics set statement_timeout = '10s';
  exception when insufficient_privilege then
    raise notice 'cannot set wm_metrics statement_timeout here (%)', sqlerrm;
  end;
end $$;

create schema if not exists wm_ops;
revoke all on schema wm_ops from public;
create table if not exists wm_ops.heartbeat (
  id      int primary key default 1 check (id = 1),
  beat_at timestamptz not null
);
comment on table wm_ops.heartbeat is 'Single-row RPO heartbeat, upserted every minute by pg_cron job wm-ops-heartbeat';
insert into wm_ops.heartbeat (id, beat_at) values (1, now()) on conflict (id) do update set beat_at = excluded.beat_at;
revoke all on wm_ops.heartbeat from public;
grant usage on schema wm_ops to wm_metrics, service_role;
grant select on wm_ops.heartbeat to wm_metrics, service_role;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      perform cron.schedule('wm-ops-heartbeat', '* * * * *',
        $job$insert into wm_ops.heartbeat (id, beat_at) values (1, now()) on conflict (id) do update set beat_at = excluded.beat_at$job$);
    exception when others then
      raise notice 'pg_cron not schedulable here (%); wm_ops.heartbeat will not advance', sqlerrm;
    end;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Realtime: alerts + camera_health (plain tables) and events (partitioned,
--     needs publish_via_partition_root). Idempotent re-assertion.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
  execute 'alter publication supabase_realtime set (publish_via_partition_root = true)';
  foreach t in array array['alerts','camera_health','events','emergency_states','notifications_inbox'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Function privileges: PostgreSQL grants EXECUTE to PUBLIC by default (schema
-- default privileges cannot remove that), so close the new wm.* functions
-- explicitly and re-open only what policies / services need.
-- ---------------------------------------------------------------------------
revoke all on function wm.model_pin(text, uuid, uuid), wm.can_read_assistant_object(text),
  wm.guard_tenant_hard_delete(), wm.apply_alert_ack(), wm.capture_config_version(), wm.bump_config_version(),
  wm.audit_row_change() from public;
grant execute on function wm.model_pin(text, uuid, uuid), wm.can_read_assistant_object(text) to authenticated, service_role;
