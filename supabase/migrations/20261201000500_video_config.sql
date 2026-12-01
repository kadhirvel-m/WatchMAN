-- =============================================================================
-- WatchMAN 0005 — recorders, cameras, health, zones, schedules, policies, rules
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Recorders (DVR/NVR). One physical box serves many channels; credentials are
-- stored as a secret reference only (wm.secret_put).
-- ---------------------------------------------------------------------------
create table public.recorders (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  site_id               uuid not null,
  name                  text not null check (length(btrim(name)) between 1 and 200),
  vendor                text not null check (vendor in ('xmeye','dahua','hikvision','cpplus','prama','uniview','onvif','generic')),
  model                 text,
  firmware              text,
  host                  text not null check (host ~ '^[A-Za-z0-9.:-]{1,253}$'),
  rtsp_port             integer not null default 554 check (rtsp_port between 1 and 65535),
  http_port             integer check (http_port between 1 and 65535),
  channels              integer not null default 8 check (channels between 1 and 256),
  max_sessions          integer not null default 4 check (max_sessions between 1 and 64),
  credential_secret_id  uuid,
  credentials_updated_at timestamptz,
  clock_offset_ms       bigint not null default 0,          -- V07: DVR clock skew vs gateway
  status                public.camera_status not null default 'unknown',
  auth_failures         integer not null default 0 check (auth_failures >= 0),  -- V02
  last_seen_at          timestamptz,
  config_version        bigint not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  deleted_at            timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index recorders_site_idx on public.recorders (site_id) where deleted_at is null;

create table public.cameras (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  site_id               uuid not null,
  recorder_id           uuid,
  channel               integer check (channel between 1 and 256),
  name                  text not null check (length(btrim(name)) between 1 and 120),
  kind                  public.camera_kind not null default 'general',
  -- stream paths WITHOUT credentials (stream-gateway injects them from the secret)
  rtsp_url_main         text check (rtsp_url_main is null or (rtsp_url_main ~ '^rtsps?://' and rtsp_url_main !~* '(password=|@)')),
  rtsp_url_sub          text check (rtsp_url_sub  is null or (rtsp_url_sub  ~ '^rtsps?://' and rtsp_url_sub  !~* '(password=|@)')),
  onvif_profile         text,
  credential_secret_id  uuid,                        -- IP camera without recorder; else inherits recorder's
  credentials_updated_at timestamptz,
  analysis_enabled      boolean not null default false,
  analysis_fps          numeric(4,1) not null default 3 check (analysis_fps between 0.5 and 15),
  use_main_stream       boolean not null default false,  -- counter/ANPR cameras
  resolution            text check (resolution is null or resolution ~ '^[0-9]{2,5}x[0-9]{2,5}$'),
  codec                 text check (codec is null or codec in ('h264','h265','mjpeg')),
  profiles              jsonb not null default '{}'::jsonb,   -- V06 day/night threshold profiles
  reference_snapshot_key text,                                -- V05 scene-diff reference
  status                public.camera_status not null default 'unknown',
  status_reason         text,
  last_frame_at         timestamptz,
  config_version        bigint not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  deleted_at            timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, recorder_id) references public.recorders (tenant_id, id) on delete set null (recorder_id),
  constraint cameras_source check (recorder_id is not null or rtsp_url_main is not null or rtsp_url_sub is not null)
);
comment on column public.cameras.credential_secret_id is 'Opaque Vault/pgcrypto secret id. Never selectable by API roles; read only via wm.get_camera_credentials() (service_role).';
create unique index cameras_recorder_channel_uniq on public.cameras (recorder_id, channel) where recorder_id is not null and deleted_at is null;
create index cameras_site_idx on public.cameras (site_id) where deleted_at is null;
create index cameras_analysis_idx on public.cameras (tenant_id) where analysis_enabled and deleted_at is null;

-- Latest health per camera (upserted by gateway from wm.health.camera.*; realtime-published)
create table public.camera_health (
  camera_id            uuid primary key,
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  site_id              uuid not null,
  status               public.camera_status not null,
  reason               text,
  fps_in               numeric(6,2) check (fps_in >= 0),
  bitrate_kbps         integer check (bitrate_kbps >= 0),
  last_frame_at        timestamptz,
  consecutive_failures integer not null default 0 check (consecutive_failures >= 0),
  reported_at          timestamptz not null,
  updated_at           timestamptz not null default now(),
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index camera_health_tenant_status_idx on public.camera_health (tenant_id, status);

-- Status transition log (uptime SLO computation, V01/V12 auto-resolve evidence)
create table public.camera_status_changes (
  id            bigint generated always as identity primary key,
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  camera_id     uuid not null,
  from_status   public.camera_status,
  to_status     public.camera_status not null,
  reason        text,
  changed_at    timestamptz not null default now(),
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
create index camera_status_changes_cam_time_idx on public.camera_status_changes (camera_id, changed_at desc);
create index camera_status_changes_time_brin on public.camera_status_changes using brin (changed_at);

create or replace function wm.log_camera_health_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.camera_status_changes (tenant_id, site_id, camera_id, from_status, to_status, reason, changed_at)
    values (new.tenant_id, new.site_id, new.camera_id, case when tg_op = 'UPDATE' then old.status end, new.status, new.reason, new.reported_at);
    update public.cameras set status = new.status, status_reason = new.reason, last_frame_at = coalesce(new.last_frame_at, last_frame_at)
     where id = new.camera_id;
  elsif new.last_frame_at is distinct from old.last_frame_at then
    update public.cameras set last_frame_at = new.last_frame_at where id = new.camera_id;
  end if;
  return new;
end $$;
create trigger trg_camera_health_change after insert or update on public.camera_health
  for each row execute function wm.log_camera_health_change();

-- ---------------------------------------------------------------------------
-- Zones (normalised polygon / line in jsonb: [[x,y],...], 0..1)
-- ---------------------------------------------------------------------------
create or replace function wm.is_valid_shape(p jsonb, p_min_points int) returns boolean
language plpgsql immutable parallel safe as $$
declare pt jsonb; n int;
begin
  if p is null or jsonb_typeof(p) <> 'array' then return false; end if;
  n := jsonb_array_length(p);
  if n < p_min_points or n > 64 then return false; end if;
  for pt in select * from jsonb_array_elements(p) loop
    if jsonb_typeof(pt) <> 'array' or jsonb_array_length(pt) <> 2
       or jsonb_typeof(pt -> 0) <> 'number' or jsonb_typeof(pt -> 1) <> 'number'
       or (pt ->> 0)::numeric not between 0 and 1 or (pt ->> 1)::numeric not between 0 and 1 then
      return false;
    end if;
  end loop;
  return true;
end $$;

create table public.zones (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  site_id     uuid not null,
  camera_id   uuid not null,
  name        text not null check (length(btrim(name)) between 1 and 120),
  kind        text not null check (kind in ('entrance','door_line','counter_staff','counter_customer','counter_surface','safe','workshop',
                                            'restricted','staff_area','gate_lane','gate_line','dock','dock_door_line','yard','parking','walkway','perimeter','custom')),
  shape_type  text not null default 'polygon' check (shape_type in ('polygon','line')),
  polygon     jsonb not null,
  direction   text check (direction is null or direction in ('in','out','both')),
  attributes  jsonb not null default '{}'::jsonb,
  enabled     boolean not null default true,
  version     integer not null default 1,
  created_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  constraint zones_shape_valid check (wm.is_valid_shape(polygon, case shape_type when 'line' then 2 else 3 end))
);
create index zones_camera_idx on public.zones (camera_id) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- Schedules (weekly windows in local time + exceptions such as holidays)
--   windows: [{"days":[1,2,3,4,5,6],"start":"09:30","end":"21:00"}]  (ISO weekday 1=Mon)
--   exceptions: [{"date":"2026-11-01","closed":true}]
-- ---------------------------------------------------------------------------
create table public.schedules (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  site_id     uuid,
  name        text not null,
  kind        text not null default 'business_hours' check (kind in ('business_hours','after_hours','always','custom')),
  timezone    text not null default 'Asia/Kolkata',
  windows     jsonb not null default '[]'::jsonb check (jsonb_typeof(windows) = 'array'),
  exceptions  jsonb not null default '[]'::jsonb check (jsonb_typeof(exceptions) = 'array'),
  version     integer not null default 1,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index schedules_tenant_idx on public.schedules (tenant_id, site_id) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- Escalation & notification policies (N03 escalation chain, N04 quiet hours)
--   escalation levels: [{"level":0,"after_s":0,"targets":[{"user_id":"..","channels":["whatsapp"]}]},
--                       {"level":1,"after_s":120,"targets":[{"role":"site_manager"}]},
--                       {"level":3,"after_s":600,"targets":[{"watchman_support":true}]}]
-- ---------------------------------------------------------------------------
create table public.escalation_policies (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  site_id     uuid,
  name        text not null,
  levels      jsonb not null check (jsonb_typeof(levels) = 'array' and jsonb_array_length(levels) between 1 and 10),
  min_severity public.severity not null default 'high',
  repeat_last_level boolean not null default false,
  is_default  boolean not null default false,
  version     integer not null default 1,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  deleted_at  timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create unique index escalation_policies_default_uniq on public.escalation_policies (tenant_id, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where is_default and deleted_at is null;

create table public.notification_policies (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  site_id           uuid,
  user_id           uuid references public.profiles(id) on delete cascade,  -- null = tenant/site default
  quiet_hours       jsonb not null default '[]'::jsonb check (jsonb_typeof(quiet_hours) = 'array'),
  quiet_min_severity_passthrough public.severity not null default 'critical',   -- N04: critical always delivered
  digest_enabled    boolean not null default true,
  digest_time_local time not null default '21:30',
  channels          public.alert_channel[] not null default array['whatsapp']::public.alert_channel[],
  locale            public.locale,
  max_alerts_per_hour integer not null default 30 check (max_alerts_per_hour between 1 and 1000),
  daily_summary     boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  constraint notification_policies_critical_passthrough check (quiet_min_severity_passthrough in ('high','critical'))
);
create unique index notification_policies_scope_uniq on public.notification_policies
  (tenant_id, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where deleted_at is null;

-- ---------------------------------------------------------------------------
-- Rule catalog (global, platform-managed) and per-tenant configuration
-- ---------------------------------------------------------------------------
create table public.rule_definitions (
  id                    text primary key check (id ~ '^(jewellery|logistics|platform)\.[a-z_]+\.[a-z0-9_]+$'),
  pack                  text not null check (pack ~ '^(jewellery|logistics|platform)\.[a-z_]+$'),
  vertical              text not null check (vertical in ('jewellery','logistics','platform')),
  name                  jsonb not null check (name ? 'en' and name ? 'ta'),
  description           jsonb not null default '{}'::jsonb,
  logic                 text not null,
  default_severity      public.severity not null,
  default_thresholds    jsonb not null default '{}'::jsonb check (jsonb_typeof(default_thresholds) = 'object'),
  threshold_schema      jsonb not null default '{}'::jsonb,
  default_cooldown_s    integer not null default 300 check (default_cooldown_s between 0 and 86400),
  default_schedule_kind text not null default 'always' check (default_schedule_kind in ('business_hours','after_hours','always')),
  required_camera_kinds public.camera_kind[] not null default '{}',
  required_zone_kinds   text[] not null default '{}',
  verification_default  jsonb not null default '{"mode":"vlm","min_score":0.6,"frames":6}'::jsonb,
  requires_erp          boolean not null default false,
  requires_consent      boolean not null default false,
  emits_alert           boolean not null default true,   -- false = analytics-only (footfall, dwell)
  phase                 text not null check (phase in ('v1','v1.5','v2')),
  difficulty            text not null check (difficulty in ('easy','medium','hard')),
  enabled               boolean not null default true,
  version               integer not null default 1,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint rule_definitions_pack_prefix check (starts_with(id, pack || '.') and starts_with(pack, vertical || '.'))
);
create index rule_definitions_pack_idx on public.rule_definitions (pack);

create table public.rule_configs (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  site_id               uuid,
  camera_id             uuid,
  rule_id               text not null references public.rule_definitions(id) on delete restrict,
  enabled               boolean not null default true,
  shadow                boolean not null default false,   -- alerts only to WatchMAN staff (tuning)
  severity              public.severity,
  thresholds            jsonb not null default '{}'::jsonb check (jsonb_typeof(thresholds) = 'object'),
  zone_ids              uuid[] not null default '{}',
  schedule_id           uuid,
  cooldown_s            integer check (cooldown_s between 0 and 86400),
  verification_policy   jsonb,
  escalation_policy_id  uuid,
  notification_policy_id uuid,
  version               integer not null default 1,
  updated_by            uuid references public.profiles(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  deleted_at            timestamptz,
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  foreign key (tenant_id, schedule_id) references public.schedules (tenant_id, id) on delete set null (schedule_id),
  foreign key (tenant_id, escalation_policy_id) references public.escalation_policies (tenant_id, id) on delete set null (escalation_policy_id),
  foreign key (notification_policy_id) references public.notification_policies (id) on delete set null,
  constraint rule_configs_camera_needs_site check (camera_id is null or site_id is not null)
);
create unique index rule_configs_scope_uniq on public.rule_configs
  (tenant_id, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(camera_id, '00000000-0000-0000-0000-000000000000'::uuid), rule_id)
  where deleted_at is null;
create index rule_configs_site_idx on public.rule_configs (site_id) where deleted_at is null;
create index rule_configs_thresholds_gin on public.rule_configs using gin (thresholds jsonb_path_ops);

-- ---------------------------------------------------------------------------
-- Site connectors (WireGuard, option A) and technician site surveys
-- ---------------------------------------------------------------------------
create table public.site_connectors (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  site_id           uuid not null,
  kind              text not null default 'wireguard' check (kind in ('wireguard')),
  serial            text,
  public_key        text not null check (public_key ~ '^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw480]=$'),
  tunnel_ip         inet not null,
  allowed_ips       cidr[] not null default '{}',
  status            text not null default 'provisioned' check (status in ('provisioned','online','offline','revoked')),
  last_handshake_at timestamptz,
  installed_by      uuid references public.profiles(id) on delete set null,
  installed_at      timestamptz,
  revoked_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create unique index site_connectors_pubkey_uniq on public.site_connectors (public_key) where revoked_at is null;
create unique index site_connectors_ip_uniq on public.site_connectors (tunnel_ip) where revoked_at is null;

create table public.site_surveys (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid not null,
  technician_id   uuid references public.profiles(id) on delete set null,
  checklist       jsonb not null default '{}'::jsonb,
  upload_mbps     numeric(6,2) check (upload_mbps >= 0),
  jitter_ms       numeric(7,2) check (jitter_ms >= 0),
  photo_keys      text[] not null default '{}',
  notes           text,
  status          text not null default 'draft' check (status in ('draft','submitted','approved','rejected')),
  completed_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index site_surveys_site_idx on public.site_surveys (site_id);

-- ---------------------------------------------------------------------------
-- Configuration versioning (P13): every change to cameras/zones/rules/schedules/
-- policies snapshots the new row; gateway offers rollback by re-applying a snapshot.
-- ---------------------------------------------------------------------------
create table public.config_versions (
  id           bigint generated always as identity primary key,
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  site_id      uuid,
  entity_type  text not null,
  entity_id    uuid not null,
  operation    text not null check (operation in ('INSERT','UPDATE','DELETE')),
  snapshot     jsonb not null,
  changed_by   uuid,
  created_at   timestamptz not null default now()
);
create index config_versions_entity_idx on public.config_versions (entity_type, entity_id, id desc);
create index config_versions_tenant_idx on public.config_versions (tenant_id, created_at desc);

create or replace function wm.capture_config_version() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r jsonb; v_site uuid;
begin
  r := to_jsonb(coalesce(new, old)) - 'credential_secret_id';
  v_site := case when tg_table_name = 'sites' then (r ->> 'id')::uuid else nullif(r ->> 'site_id', '')::uuid end;
  insert into public.config_versions (tenant_id, site_id, entity_type, entity_id, operation, snapshot, changed_by)
  values ((r ->> 'tenant_id')::uuid, v_site, tg_table_name, (r ->> 'id')::uuid, tg_op, r, (select auth.uid()));
  return coalesce(new, old);
end $$;

-- bump version counters on change so services can detect stale caches
create or replace function wm.bump_version() returns trigger
language plpgsql as $$
begin
  if to_jsonb(new) - 'version' - 'updated_at' is distinct from to_jsonb(old) - 'version' - 'updated_at' then
    new.version := old.version + 1;
  end if;
  return new;
end $$;

create or replace function wm.bump_config_version() returns trigger
language plpgsql as $$
begin
  if to_jsonb(new) - 'config_version' - 'updated_at' - 'status' - 'status_reason' - 'last_frame_at' - 'last_seen_at' - 'auth_failures'
     is distinct from to_jsonb(old) - 'config_version' - 'updated_at' - 'status' - 'status_reason' - 'last_frame_at' - 'last_seen_at' - 'auth_failures' then
    new.config_version := old.config_version + 1;
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['zones','schedules','rule_configs','escalation_policies'] loop
    execute format('create trigger trg_%1$s_bump_version before update on public.%1$I for each row execute function wm.bump_version()', t);
  end loop;
  foreach t in array array['cameras','recorders','sites'] loop
    execute format('create trigger trg_%1$s_bump_config_version before update on public.%1$I for each row execute function wm.bump_config_version()', t);
  end loop;
  foreach t in array array['cameras','recorders','zones','schedules','rule_configs','escalation_policies','notification_policies','sites'] loop
    execute format('create trigger trg_%1$s_config_version after insert or update or delete on public.%1$I for each row execute function wm.capture_config_version()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Camera credential API
-- ---------------------------------------------------------------------------
create or replace function wm.set_camera_credentials(p_camera_id uuid, p_username text, p_password text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare c public.cameras; v_secret uuid;
begin
  select * into c from public.cameras where id = p_camera_id and deleted_at is null;
  if not found then raise exception 'camera not found' using errcode = 'no_data_found'; end if;
  if (select auth.uid()) is not null and not wm.has_permission('camera:credentials_write', c.tenant_id, c.site_id) then
    raise exception 'permission denied: camera:credentials_write' using errcode = 'insufficient_privilege';
  end if;
  if p_username is null or length(p_username) = 0 or length(p_username) > 128 or p_password is null or length(p_password) > 256 then
    raise exception 'invalid credentials' using errcode = 'check_violation';
  end if;
  v_secret := wm.secret_put(jsonb_build_object('u', p_username, 'p', p_password)::text, 'camera:' || p_camera_id::text, c.credential_secret_id);
  -- V02: a credential change re-enables connection attempts
  update public.cameras
     set credential_secret_id = v_secret, credentials_updated_at = now(),
         status = case when status = 'auth_failed' then 'unknown' else status end
   where id = p_camera_id;
end $$;

create or replace function wm.set_recorder_credentials(p_recorder_id uuid, p_username text, p_password text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare r public.recorders; v_secret uuid;
begin
  select * into r from public.recorders where id = p_recorder_id and deleted_at is null;
  if not found then raise exception 'recorder not found' using errcode = 'no_data_found'; end if;
  if (select auth.uid()) is not null and not wm.has_permission('camera:credentials_write', r.tenant_id, r.site_id) then
    raise exception 'permission denied: camera:credentials_write' using errcode = 'insufficient_privilege';
  end if;
  if p_username is null or length(p_username) = 0 or length(p_username) > 128 or p_password is null or length(p_password) > 256 then
    raise exception 'invalid credentials' using errcode = 'check_violation';
  end if;
  v_secret := wm.secret_put(jsonb_build_object('u', p_username, 'p', p_password)::text, 'recorder:' || p_recorder_id::text, r.credential_secret_id);
  update public.recorders
     set credential_secret_id = v_secret, credentials_updated_at = now(), auth_failures = 0,
         status = case when status = 'auth_failed' then 'unknown' else status end
   where id = p_recorder_id;
  update public.cameras set status = 'unknown' where recorder_id = p_recorder_id and status = 'auth_failed';
end $$;

-- service_role only: resolves camera secret, falling back to its recorder's
create or replace function wm.get_camera_credentials(p_camera_id uuid)
returns table (username text, password text)
language plpgsql stable security definer set search_path = '' as $$
declare v_secret uuid; v jsonb;
begin
  select coalesce(c.credential_secret_id, r.credential_secret_id) into v_secret
    from public.cameras c left join public.recorders r on r.id = c.recorder_id
   where c.id = p_camera_id;
  if v_secret is null then return; end if;
  v := wm.secret_get(v_secret)::jsonb;
  return query select v ->> 'u', v ->> 'p';
end $$;

revoke all on function wm.get_camera_credentials(uuid) from public;
grant execute on function wm.get_camera_credentials(uuid) to service_role;
grant execute on function wm.set_camera_credentials(uuid, text, text), wm.set_recorder_credentials(uuid, text, text) to authenticated, service_role;

select wm.add_updated_at_trigger(t) from unnest(array[
  'public.recorders','public.cameras','public.zones','public.schedules','public.escalation_policies',
  'public.notification_policies','public.rule_definitions','public.rule_configs','public.site_connectors','public.site_surveys','public.camera_health'
]::regclass[]) t;
