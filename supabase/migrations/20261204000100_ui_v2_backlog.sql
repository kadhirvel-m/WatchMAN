-- =============================================================================
-- WatchMAN 0022 — UI v2 + competitor backlog (contract v1.2 §4.6/§4.7)
--   Storage for the operations that answered 501 until now: live/playback media
--   sessions, rule test-on-clip jobs, self sessions, platform status, face
--   enrolment jobs, plan changes, payment links, model registry, dealer
--   inventory, and the BL-xx backlog (evidence escrow, recorder health,
--   learned suppression, snoozes, incident threads, checklists, certificates,
--   DPDP privacy kit, deterrence, appearance search, billing exceptions,
--   image quality, bandwidth, patrol, logistics proof, zone analytics, live
--   share links, robbery-mode drills, synopsis reels, watch-list, crime
--   alerts, operator queue, access events, edge boxes, placement, SSO) plus
--   the ai-brain additions (contracts/additions/ai-brain.md §6).
--
--   Rules kept from earlier migrations:
--   * every tenant table: tenant_id NOT NULL (except the explicitly global
--     catalogue rows of deterrence_messages / inventory_items), composite FKs
--     (tenant_id, x) to tenant-owned parents, RLS via wm._std_policies or an
--     explicit policy, anon revoked, an index leading with tenant_id;
--   * the gateway (service role) is the only writer of derived / pipeline
--     tables (write perm NULL) so RLS stays read-only for clients;
--   * updated_at maintained by trigger; configuration tables audited.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 0. Enums
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type where typname = 'media_session_kind') then
    create type public.media_session_kind as enum ('live','playback','share');
  end if;
  if not exists (select 1 from pg_type where typname = 'job_status') then
    create type public.job_status as enum ('queued','running','succeeded','failed');
  end if;
  if not exists (select 1 from pg_type where typname = 'site_config_kind') then
    create type public.site_config_kind as enum ('escrow','checklists','bandwidth','patrol');
  end if;
  if not exists (select 1 from pg_type where typname = 'tenant_config_kind') then
    create type public.tenant_config_kind as enum ('billing_exception_rules','packing_stations','emergency','sso');
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Columns on existing tables
-- ---------------------------------------------------------------------------
-- composite (tenant_id, id) keys so child rows can never point at another tenant's parent
do $$
declare t text;
begin
  foreach t in array array['subscriptions','invoices','evidence_packs','incidents'] loop
    if not exists (select 1 from pg_constraint where conname = t || '_tenant_id_id_key') then
      execute format('alter table public.%I add constraint %I unique (tenant_id, id)', t, t || '_tenant_id_id_key');
    end if;
  end loop;
end $$;

-- BL-07 / ai-brain site.arm: arming state of a site
alter table public.sites add column if not exists armed boolean not null default false;
alter table public.sites add column if not exists armed_mode text check (armed_mode is null or armed_mode in ('away','night','perimeter','manual','auto'));
alter table public.sites add column if not exists armed_at timestamptz;
alter table public.sites add column if not exists armed_by uuid;
-- vision-worker config_store reads cameras.heatmap / cameras.escrow (BL-01, analytics heatmap)
alter table public.cameras add column if not exists heatmap jsonb not null default '{}'::jsonb;
alter table public.cameras add column if not exists escrow jsonb not null default '{}'::jsonb;
-- BL-06 incident threads
alter table public.alerts add column if not exists thread_id uuid;
create index if not exists alerts_thread_idx on public.alerts (thread_id) where thread_id is not null;
-- BL-04 snoozes and BL-05 learned suppressions are suppression reasons too
do $$
declare c text;
begin
  select conname into c from pg_constraint where conrelid = 'public.alerts'::regclass and contype = 'c'
     and pg_get_constraintdef(oid) like '%suppressed_reason%';
  if c is not null then execute format('alter table public.alerts drop constraint %I', c); end if;
  alter table public.alerts add constraint alerts_suppressed_reason_check check (suppressed_reason in
    ('maintenance','mute','quiet_hours','cooldown','storm','shadow','tenant_paused','snoozed','learned'));
end $$;
-- BL-23 gate photo set
alter table public.vehicles_seen add column if not exists photo_frames jsonb not null default '[]'::jsonb;
alter table public.vehicles_seen add column if not exists seal_ocr text check (seal_ocr is null or length(seal_ocr) <= 64);
alter table public.vehicles_seen add column if not exists seal_erp text check (seal_erp is null or length(seal_erp) <= 64);
alter table public.vehicles_seen add column if not exists damage_notes text check (damage_notes is null or length(damage_notes) <= 2000);
-- vision-worker reads the expected seal of a trip
alter table public.erp_records add column if not exists seal_number text check (seal_number is null or length(seal_number) <= 64);
-- BL-08 evidence certificates place a legal hold; BL-10 drills mark states as drills
alter table public.emergency_states add column if not exists is_drill boolean not null default false;

-- ---------------------------------------------------------------------------
-- 2. Configuration documents (one per site / tenant and kind)
-- ---------------------------------------------------------------------------
create table if not exists public.site_configs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  site_id     uuid not null,
  kind        public.site_config_kind not null,
  config      jsonb not null default '{}'::jsonb,
  version     integer not null default 1 check (version >= 1),
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, site_id, kind),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
comment on table public.site_configs is 'Per-site feature settings: escrow (BL-01), shutter/checklists (BL-07), bandwidth budget (BL-21), patrol (BL-22).';
create index if not exists site_configs_site_idx on public.site_configs (site_id, kind);

create table if not exists public.tenant_configs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  kind        public.tenant_config_kind not null,
  config      jsonb not null default '{}'::jsonb,
  secret_id   uuid,                       -- write-only secret (SSO client secret) in the secret store
  version     integer not null default 1 check (version >= 1),
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, kind),
  constraint tenant_configs_no_secret_in_config check (not (config ? 'client_secret'))
);
comment on table public.tenant_configs is 'Per-tenant feature settings: billing exception rules (BL-16), packing stations (BL-25), robbery mode (BL-10), SSO (BL-46; secret only in vault).';

-- ---------------------------------------------------------------------------
-- 3. Live / playback / share media sessions (UI v2, BL-35)
-- ---------------------------------------------------------------------------
create table if not exists public.media_sessions (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  site_id             uuid not null,
  camera_id           uuid not null,
  kind                public.media_session_kind not null,
  mode                text not null check (mode in ('webrtc','hls','mjpeg','snapshot','mp4')),
  quality             text not null default 'sub' check (quality in ('main','sub')),
  user_id             uuid references public.profiles(id) on delete set null,
  live_share_id       uuid,
  upstream_session_id text check (upstream_session_id is null or length(upstream_session_id) <= 128),
  shard               integer,
  viewer_ip_masked    text check (viewer_ip_masked is null or length(viewer_ip_masked) <= 64),
  from_ts             timestamptz,
  to_ts               timestamptz,
  expires_at          timestamptz not null,
  ended_at            timestamptz,
  created_at          timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  constraint media_sessions_range check (kind <> 'playback' or (from_ts is not null and to_ts is not null and to_ts > from_ts and to_ts - from_ts <= interval '2 hours'))
);
create index if not exists media_sessions_camera_idx on public.media_sessions (camera_id, created_at desc);
create index if not exists media_sessions_tenant_idx on public.media_sessions (tenant_id, created_at desc);
create index if not exists media_sessions_user_idx on public.media_sessions (user_id) where user_id is not null;
create index if not exists media_sessions_open_idx on public.media_sessions (expires_at) where ended_at is null;

-- ---------------------------------------------------------------------------
-- 4. Rule test-on-clip jobs (UI v2; vision-worker wm.cmd.rule_test.request)
-- ---------------------------------------------------------------------------
create table if not exists public.rule_test_jobs (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  site_id      uuid,
  camera_id    uuid,
  clip_id      uuid,
  rule_id      text not null check (length(rule_id) between 3 and 200),
  status       public.job_status not null default 'queued',
  progress     real not null default 0 check (progress between 0 and 1),
  request      jsonb not null default '{}'::jsonb,
  result       jsonb,
  error        text check (error is null or length(error) <= 1000),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
create index if not exists rule_test_jobs_tenant_idx on public.rule_test_jobs (tenant_id, created_at desc);
create index if not exists rule_test_jobs_site_idx on public.rule_test_jobs (site_id) where site_id is not null;
create index if not exists rule_test_jobs_clip_idx on public.rule_test_jobs (clip_id) where clip_id is not null;
create index if not exists rule_test_jobs_pending_idx on public.rule_test_jobs (status, created_at) where status in ('queued','running');

-- ---------------------------------------------------------------------------
-- 5. Self sessions (GET /me/sessions) and platform status (GET /status)
-- ---------------------------------------------------------------------------
create table if not exists public.user_sessions (
  session_id   text primary key check (length(session_id) between 8 and 128),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  aal          text not null default 'aal1' check (aal in ('aal1','aal2')),
  user_agent   text check (user_agent is null or length(user_agent) <= 300),
  device       text check (device is null or length(device) <= 120),
  ip_masked    text check (ip_masked is null or length(ip_masked) <= 64),
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz,
  revoked_at   timestamptz,
  revoked_by   uuid references public.profiles(id) on delete set null
);
comment on table public.user_sessions is 'Signed-in sessions seen by the gateway (session_id JWT claim); revoking one adds a token_revocations row. Self-visible only.';
create index if not exists user_sessions_user_idx on public.user_sessions (user_id, last_seen_at desc);

create table if not exists public.status_incidents (
  id           uuid primary key default gen_random_uuid(),
  title        jsonb not null check (title ? 'en'),
  status       text not null default 'investigating' check (status in ('investigating','identified','monitoring','resolved')),
  impact       text not null default 'degraded' check (impact in ('operational','degraded','partial_outage','major_outage','maintenance')),
  components   text[] not null default '{}',
  updates      jsonb not null default '[]'::jsonb,
  started_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
comment on table public.status_incidents is 'Customer-facing platform incidents (GET /status). Global; readable by every signed-in user.';
create index if not exists status_incidents_open_idx on public.status_incidents (started_at desc) where resolved_at is null;

-- ---------------------------------------------------------------------------
-- 6. Organisation: face enrolment, plan changes, payment links
-- ---------------------------------------------------------------------------
create table if not exists public.face_enrolment_jobs (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  site_id      uuid,
  staff_id     uuid not null,
  consent_id   uuid,
  status       text not null default 'queued' check (status in ('queued','enrolled','failed')),
  accepted     integer not null default 0 check (accepted between 0 and 5),
  rejected     jsonb not null default '[]'::jsonb,
  photo_keys   text[] not null default '{}',
  error        text check (error is null or length(error) <= 500),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade
);
create index if not exists face_enrolment_jobs_tenant_idx on public.face_enrolment_jobs (tenant_id, created_at desc);
create index if not exists face_enrolment_jobs_staff_idx on public.face_enrolment_jobs (staff_id);
create index if not exists face_enrolment_jobs_site_idx on public.face_enrolment_jobs (site_id) where site_id is not null;
create index if not exists face_enrolment_jobs_consent_idx on public.face_enrolment_jobs (consent_id) where consent_id is not null;

create table if not exists public.plan_change_requests (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  subscription_id    uuid not null,
  current_plan_id    uuid not null references public.plans(id),
  plan_id            uuid not null references public.plans(id),
  effective          text not null check (effective in ('now','next_cycle')),
  effective_at       timestamptz not null,
  proration_paise    bigint not null default 0,
  new_monthly_paise  bigint not null default 0 check (new_monthly_paise >= 0),
  gst_paise          bigint not null default 0,
  status             text not null default 'requested' check (status in ('requested','applied','rejected','cancelled')),
  requires_approval  boolean not null default false,
  ticket_id          uuid,
  requested_by       uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (tenant_id, subscription_id) references public.subscriptions (tenant_id, id) on delete cascade
);
create index if not exists plan_change_requests_tenant_idx on public.plan_change_requests (tenant_id, created_at desc);
create index if not exists plan_change_requests_current_plan_idx on public.plan_change_requests (current_plan_id);
create index if not exists plan_change_requests_sub_idx on public.plan_change_requests (subscription_id);
create index if not exists plan_change_requests_ticket_idx on public.plan_change_requests (ticket_id) where ticket_id is not null;

create table if not exists public.payment_links (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  invoice_id    uuid not null,
  provider      text not null default 'razorpay' check (provider in ('razorpay')),
  link_id       text not null check (length(link_id) between 3 and 64),
  url           text not null check (url ~ '^https://'),
  amount_paise  bigint not null check (amount_paise > 0),
  status        text not null default 'created' check (status in ('created','paid','expired','cancelled')),
  expires_at    timestamptz not null,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (provider, link_id),
  foreign key (tenant_id, invoice_id) references public.invoices (tenant_id, id) on delete cascade
);
create index if not exists payment_links_tenant_idx on public.payment_links (tenant_id, created_at desc);
create index if not exists payment_links_invoice_idx on public.payment_links (invoice_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 7. Super-admin model registry (global) and dealer inventory
-- ---------------------------------------------------------------------------
create table if not exists public.model_versions (
  id              text primary key check (id ~ '^[a-z0-9][a-z0-9._:-]{1,99}$'),
  task            text not null check (length(task) between 2 and 64),
  name            text not null check (length(name) between 1 and 120),
  version         text not null check (length(version) between 1 and 64),
  stage           text not null default 'shadow' check (stage in ('shadow','canary','ga','retired')),
  canary_percent  integer not null default 0 check (canary_percent between 0 and 100),
  tenant_ids      uuid[] not null default '{}',
  pinned          boolean not null default false,
  metrics         jsonb not null default '{}'::jsonb,
  previous_stage  text,
  promoted_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (task, name, version)
);
comment on table public.model_versions is 'Vision model registry (stages shadow/canary/ga). Platform staff only; rollouts publish config.changed kind=model_rollout.';
create index if not exists model_versions_task_idx on public.model_versions (task, stage);

create table if not exists public.inventory_items (
  id             uuid primary key default gen_random_uuid(),
  dealer_id      uuid references public.dealers(id) on delete cascade,
  tenant_id      uuid,                    -- set with site_id once installed (no tenant FK: stock outlives a tenant)
  site_id        uuid,
  technician_id  uuid references public.profiles(id) on delete set null,
  sku            text not null check (length(sku) between 1 and 64),
  name           text not null check (length(name) between 1 and 200),
  kind           text not null check (kind in ('connector','nvr','camera','poe_switch','cable','other')),
  serial         text check (serial is null or length(serial) <= 120),
  status         text not null default 'in_stock' check (status in ('in_stock','assigned','installed','rma')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete set null,
  constraint inventory_items_site_pair check ((tenant_id is null) = (site_id is null))
);
comment on table public.inventory_items is 'Dealer stock and technician parts; tenant_id/site_id are set once a part is installed (tenant then sees it with site:read).';
create index if not exists inventory_items_dealer_idx on public.inventory_items (dealer_id, status);
create index if not exists inventory_items_tenant_idx on public.inventory_items (tenant_id) where tenant_id is not null;
create index if not exists inventory_items_site_idx on public.inventory_items (site_id) where site_id is not null;
create unique index if not exists inventory_items_serial_uidx on public.inventory_items (sku, serial) where serial is not null;

-- ---------------------------------------------------------------------------
-- 8. BL-01 evidence escrow objects, BL-02 recorder health
-- ---------------------------------------------------------------------------
create table if not exists public.escrow_objects (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid not null,
  camera_id          uuid not null,
  kind               text not null check (kind in ('clip','keyframe')),
  trigger            text not null check (trigger in ('critical_alert','armed_buffer','recorder_offline')),
  alert_id           uuid,
  incident_id        uuid,
  started_at         timestamptz not null,
  ended_at           timestamptz,
  bytes              bigint not null default 0 check (bytes >= 0),
  sha256             text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bucket             text not null default 'evidence' check (bucket in ('evidence','clips','snapshots')),
  storage_key        text not null check (starts_with(storage_key, tenant_id::text || '/')),
  object_lock_until  timestamptz not null,
  created_at         timestamptz not null default now(),
  unique (bucket, storage_key),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
create index if not exists escrow_objects_tenant_idx on public.escrow_objects (tenant_id, created_at desc);
create index if not exists escrow_objects_camera_idx on public.escrow_objects (camera_id, started_at desc);
create index if not exists escrow_objects_site_idx on public.escrow_objects (site_id, created_at desc);
create index if not exists escrow_objects_alert_idx on public.escrow_objects (alert_id) where alert_id is not null;
create index if not exists escrow_objects_incident_idx on public.escrow_objects (incident_id) where incident_id is not null;
create index if not exists escrow_objects_sha_idx on public.escrow_objects (sha256);

create table if not exists public.recorder_health (
  recorder_id  uuid primary key,
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  site_id      uuid not null,
  status       text not null check (status in ('ok','degraded','error','unsupported','auth_stopped','locked','unreachable')),
  report       jsonb not null default '{}'::jsonb,
  polled_at    timestamptz not null,
  updated_at   timestamptz not null default now(),
  foreign key (tenant_id, recorder_id) references public.recorders (tenant_id, id) on delete cascade,
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
comment on table public.recorder_health is 'Latest wm.health.recorder report per DVR/NVR (stream-gateway BL-02 poller).';
create index if not exists recorder_health_tenant_idx on public.recorder_health (tenant_id, status);
create index if not exists recorder_health_site_idx on public.recorder_health (site_id);

-- ---------------------------------------------------------------------------
-- 9. BL-05 learned suppression (vision-worker reads suppression_rules), BL-04 snoozes
-- ---------------------------------------------------------------------------
create table if not exists public.suppression_rules (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  site_id             uuid,
  camera_id           uuid not null,
  rule_id             text check (rule_id is null or length(rule_id) between 1 and 200),
  classes             text[] not null default '{}',
  region              jsonb not null check (jsonb_typeof(region) = 'array' and jsonb_array_length(region) = 4),
  region_polygon      jsonb,
  min_overlap         real not null default 0.3 check (min_overlap between 0 and 1),
  exemplars           jsonb not null default '[]'::jsonb,
  embedding_model     text,
  similarity          real not null default 0.86 check (similarity between 0 and 1),
  time_of_day         jsonb,
  status              text not null default 'active' check (status in ('proposed','active','revoked','expired')),
  source              text not null default 'manual' check (source in ('alert_feedback','tuner','manual')),
  reason              text check (reason is null or length(reason) <= 200),
  alert_id            uuid,
  source_event_id     uuid,
  source_feedback_id  uuid,
  created_by          uuid references public.profiles(id) on delete set null,
  accepted_at         timestamptz,
  accepted_by         uuid references public.profiles(id) on delete set null,
  revoked_at          timestamptz,
  revoked_by          uuid references public.profiles(id) on delete set null,
  expires_at          timestamptz not null default now() + interval '30 days',
  max_idle_days       real default 14,
  hit_count           integer not null default 0 check (hit_count >= 0),
  last_hit_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  -- life-safety rules are never suppressible (vision-worker enforces the same list)
  constraint suppression_rules_not_safety check (rule_id is null or (rule_id !~ '(fire|smoke|panic|lockdown|man_down|sos)'))
);
create index if not exists suppression_rules_tenant_idx on public.suppression_rules (tenant_id, status);
create index if not exists suppression_rules_camera_idx on public.suppression_rules (camera_id, status);
create index if not exists suppression_rules_site_idx on public.suppression_rules (site_id) where site_id is not null;
create index if not exists suppression_rules_accepted_by_idx on public.suppression_rules (accepted_by) where accepted_by is not null;
create index if not exists suppression_rules_alert_idx on public.suppression_rules (alert_id) where alert_id is not null;
create unique index if not exists suppression_rules_feedback_uidx on public.suppression_rules (tenant_id, source_feedback_id) where source_feedback_id is not null;

create table if not exists public.alert_snoozes (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid,
  camera_id     uuid,
  rule_id       text check (rule_id is null or length(rule_id) between 1 and 200),
  scope         text not null check (scope in ('camera','rule','camera_rule')),
  set_by        uuid references public.profiles(id) on delete set null,
  channel       text not null default 'web' check (channel in ('whatsapp','web','mobile')),
  reason        text check (reason is null or length(reason) <= 500),
  action_id     uuid,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null,
  cancelled_at  timestamptz,
  cancelled_by  uuid references public.profiles(id) on delete set null,
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  constraint alert_snoozes_scope check ((scope = 'camera' and camera_id is not null) or (scope = 'rule' and rule_id is not null)
                                        or (scope = 'camera_rule' and camera_id is not null and rule_id is not null)),
  constraint alert_snoozes_window check (expires_at > created_at and expires_at - created_at <= interval '7 days')
);
create index if not exists alert_snoozes_tenant_idx on public.alert_snoozes (tenant_id, expires_at desc);
create index if not exists alert_snoozes_camera_idx on public.alert_snoozes (camera_id) where camera_id is not null;
create index if not exists alert_snoozes_site_idx on public.alert_snoozes (site_id) where site_id is not null;
create index if not exists alert_snoozes_cancelled_by_idx on public.alert_snoozes (cancelled_by) where cancelled_by is not null;
create index if not exists alert_snoozes_set_by_idx on public.alert_snoozes (set_by) where set_by is not null;
create unique index if not exists alert_snoozes_action_uidx on public.alert_snoozes (tenant_id, action_id) where action_id is not null;

-- ---------------------------------------------------------------------------
-- 10. BL-06 incident threads, BL-07 checklist runs
-- ---------------------------------------------------------------------------
create table if not exists public.alert_threads (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid not null,
  status             text not null default 'open' check (status in ('open','acknowledged','resolved')),
  severity           public.severity not null,
  title              jsonb not null default '{}'::jsonb,
  rule_family        text not null check (length(rule_family) between 1 and 200),
  alert_count        integer not null default 1 check (alert_count >= 1),
  first_alert_at     timestamptz not null,
  last_alert_at      timestamptz not null,
  acknowledged_at    timestamptz,
  acknowledged_by    uuid references public.profiles(id) on delete set null,
  whatsapp_messages  integer not null default 0 check (whatsapp_messages >= 0),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists alert_threads_tenant_idx on public.alert_threads (tenant_id, last_alert_at desc);
create index if not exists alert_threads_site_idx on public.alert_threads (site_id, rule_family, last_alert_at desc);

create table if not exists public.checklist_runs (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  site_id        uuid not null,
  kind           text not null check (kind in ('opening','closing')),
  status         text not null default 'pending' check (status in ('passed','failed','partial','pending')),
  shutter_state  text not null default 'unknown' check (shutter_state in ('open','closed','partly_open','unknown')),
  started_at     timestamptz not null default now(),
  completed_at   timestamptz,
  by_name        text check (by_name is null or length(by_name) <= 120),
  items          jsonb not null default '[]'::jsonb,
  source_ref     text check (source_ref is null or length(source_ref) <= 128),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists checklist_runs_tenant_idx on public.checklist_runs (tenant_id, started_at desc);
create index if not exists checklist_runs_site_idx on public.checklist_runs (site_id, started_at desc);
create unique index if not exists checklist_runs_source_uidx on public.checklist_runs (tenant_id, source_ref) where source_ref is not null;

-- ---------------------------------------------------------------------------
-- 11. BL-08 evidence certificates, BL-32 periodic certificates
-- ---------------------------------------------------------------------------
create table if not exists public.evidence_certificates (
  id                  uuid primary key default gen_random_uuid(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  site_id             uuid,
  evidence_pack_id    uuid not null,
  variant             text not null check (variant in ('court_bsa63','insurer')),
  status              text not null default 'ready' check (status in ('draft','ready')),
  language            text not null default 'en' check (language in ('en','ta')),
  signer_name         text not null check (length(signer_name) between 2 and 120),
  signer_designation  text check (signer_designation is null or length(signer_designation) <= 120),
  insurer_template    text check (insurer_template is null or length(insurer_template) <= 64),
  storage_key         text not null check (starts_with(storage_key, tenant_id::text || '/')),
  sha256              text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  legal_hold_id       uuid,
  created_by          uuid references public.profiles(id) on delete set null,
  generated_at        timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, evidence_pack_id) references public.evidence_packs (tenant_id, id) on delete cascade
);
create index if not exists evidence_certificates_tenant_idx on public.evidence_certificates (tenant_id, generated_at desc);
create index if not exists evidence_certificates_pack_idx on public.evidence_certificates (evidence_pack_id);
create index if not exists evidence_certificates_site_idx on public.evidence_certificates (site_id) where site_id is not null;
create index if not exists evidence_certificates_sha_idx on public.evidence_certificates (sha256);
create index if not exists evidence_certificates_hold_idx on public.evidence_certificates (legal_hold_id) where legal_hold_id is not null;

create table if not exists public.periodic_certificates (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid,
  kind          text not null check (kind in ('monthly_insurer','roi')),
  period        text not null check (period ~ '^[0-9]{4}-[0-9]{2}$'),
  status        text not null default 'generating' check (status in ('generating','ready','failed')),
  metrics       jsonb not null default '{}'::jsonb,
  storage_key   text check (storage_key is null or starts_with(storage_key, tenant_id::text || '/')),
  sha256        text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  error         text,
  generated_at  timestamptz,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists periodic_certificates_tenant_idx on public.periodic_certificates (tenant_id, period desc);
create index if not exists periodic_certificates_site_idx on public.periodic_certificates (site_id) where site_id is not null;
create index if not exists periodic_certificates_sha_idx on public.periodic_certificates (sha256) where sha256 is not null;
create unique index if not exists periodic_certificates_uidx on public.periodic_certificates (tenant_id, kind, period, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ---------------------------------------------------------------------------
-- 12. BL-09 DPDP privacy kit
-- ---------------------------------------------------------------------------
create table if not exists public.privacy_intake_codes (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  code          text not null unique check (code ~ '^[A-Za-z0-9_-]{8,64}$'),
  size          text not null default 'A4' check (size in ('A4','A3')),
  languages     text[] not null default '{en,ta}',
  grievance     jsonb not null default '{}'::jsonb,
  storage_key   text check (storage_key is null or starts_with(storage_key, tenant_id::text || '/')),
  sha256        text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  revoked_at    timestamptz,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists privacy_intake_codes_tenant_idx on public.privacy_intake_codes (tenant_id, created_at desc);
create index if not exists privacy_intake_codes_site_idx on public.privacy_intake_codes (site_id, created_at desc);

create table if not exists public.camera_privacy (
  camera_id          uuid primary key,
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid not null,
  masks              jsonb not null default '[]'::jsonb check (jsonb_typeof(masks) = 'array'),
  face_blur_exports  boolean not null default false,
  purpose            jsonb not null default '{}'::jsonb,   -- empty = the standard purpose text (gateway)
  lawful_basis       text not null default 'legitimate_use' check (lawful_basis in ('legitimate_use','consent','legal_obligation','employment')),
  audio              boolean not null default false,
  version            integer not null default 1 check (version >= 1),
  updated_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
comment on table public.camera_privacy is 'BL-09 per-camera privacy masks (applied before inference, storage and live view), purpose, lawful basis and audio flag.';
create index if not exists camera_privacy_tenant_idx on public.camera_privacy (tenant_id);
create index if not exists camera_privacy_site_idx on public.camera_privacy (site_id);

-- ---------------------------------------------------------------------------
-- 13. BL-10 robbery-mode drills, BL-13 deterrence
-- ---------------------------------------------------------------------------
create table if not exists public.emergency_drills (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  status        text not null default 'scheduled' check (status in ('scheduled','running','passed','failed')),
  scheduled_at  timestamptz not null default now(),
  started_at    timestamptz,
  completed_at  timestamptz,
  steps         jsonb not null default '[]'::jsonb,
  next_due_at   timestamptz,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists emergency_drills_tenant_idx on public.emergency_drills (tenant_id, scheduled_at desc);
create index if not exists emergency_drills_site_idx on public.emergency_drills (site_id, scheduled_at desc);

create table if not exists public.deterrence_outputs (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid not null,
  name               text not null check (length(btrim(name)) between 1 and 120),
  kind               text not null check (kind in ('dvr_alarm_out','ip_speaker','sip_horn','strobe')),
  recorder_id        uuid,
  channel            integer check (channel is null or channel between 1 and 64),
  status             text not null default 'unknown' check (status in ('ok','offline','unknown')),
  cooldown_s         integer not null default 60 check (cooldown_s between 0 and 3600),
  auto_trigger       boolean not null default false,
  last_triggered_at  timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, recorder_id) references public.recorders (tenant_id, id) on delete set null (recorder_id)
);
create index if not exists deterrence_outputs_tenant_idx on public.deterrence_outputs (tenant_id, site_id) where deleted_at is null;
create index if not exists deterrence_outputs_site_idx on public.deterrence_outputs (site_id);
create index if not exists deterrence_outputs_recorder_idx on public.deterrence_outputs (recorder_id) where recorder_id is not null;

create table if not exists public.deterrence_messages (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid references public.tenants(id) on delete cascade,   -- null = built-in catalogue message
  name         jsonb not null check (name ? 'en'),
  language     text not null check (language in ('en','ta')),
  duration_s   real not null check (duration_s > 0 and duration_s <= 120),
  audio_key    text not null check (length(audio_key) between 3 and 512),
  builtin      boolean not null default false,
  created_at   timestamptz not null default now(),
  constraint deterrence_messages_builtin check (builtin = (tenant_id is null))
);
create index if not exists deterrence_messages_tenant_idx on public.deterrence_messages (tenant_id, language);

create table if not exists public.deterrence_triggers (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid not null,
  output_id       uuid not null,
  message_id      uuid references public.deterrence_messages(id) on delete set null,
  alert_id        uuid,
  status          text not null check (status in ('sent','cooldown','failed')),
  duration_s      integer not null default 10 check (duration_s between 3 and 120),
  reason          text check (reason is null or length(reason) <= 500),
  source          text not null default 'manual' check (source in ('manual','auto','assistant','drill')),
  triggered_by    uuid references public.profiles(id) on delete set null,
  triggered_at    timestamptz not null default now(),
  cooldown_until  timestamptz,
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, output_id) references public.deterrence_outputs (tenant_id, id) on delete cascade
);
create index if not exists deterrence_triggers_tenant_idx on public.deterrence_triggers (tenant_id, triggered_at desc);
create index if not exists deterrence_triggers_output_idx on public.deterrence_triggers (output_id, triggered_at desc);
create index if not exists deterrence_triggers_site_idx on public.deterrence_triggers (site_id);
create index if not exists deterrence_triggers_message_idx on public.deterrence_triggers (message_id) where message_id is not null;
create index if not exists deterrence_triggers_alert_idx on public.deterrence_triggers (alert_id) where alert_id is not null;
create index if not exists deterrence_triggers_by_idx on public.deterrence_triggers (triggered_by) where triggered_by is not null;

-- ---------------------------------------------------------------------------
-- 14. BL-14 synopsis reels, BL-15 appearance embeddings (pgvector, 256 d)
-- ---------------------------------------------------------------------------
create table if not exists public.synopsis_reels (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  site_id        uuid not null,
  night          date not null,
  armed_from     timestamptz not null,
  armed_to       timestamptz not null,
  status         text not null default 'building' check (status in ('ready','empty','building','failed')),
  objects        integer not null default 0 check (objects >= 0),
  duration_s     real,
  video_key      text check (video_key is null or starts_with(video_key, tenant_id::text || '/')),
  thumbnail_key  text check (thumbnail_key is null or starts_with(thumbnail_key, tenant_id::text || '/')),
  summary        jsonb not null default '{}'::jsonb,
  items          jsonb not null default '[]'::jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (tenant_id, site_id, night),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists synopsis_reels_site_idx on public.synopsis_reels (site_id, night desc);

create table if not exists public.appearance_embeddings (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid not null,
  camera_id        uuid not null,
  kind             text not null check (kind in ('person','vehicle')),
  track_id         text not null check (length(track_id) between 1 and 128),
  event_id         uuid,
  at               timestamptz not null,
  attributes       jsonb not null default '{}'::jsonb,
  snapshot_key     text check (snapshot_key is null or starts_with(snapshot_key, tenant_id::text || '/')),
  embedding_model  text not null default 'hsv-hist-v1',
  embedding        extensions.vector(256) not null,
  created_at       timestamptz not null default now(),
  unique (tenant_id, camera_id, track_id, at),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
comment on table public.appearance_embeddings is 'BL-15 appearance re-id descriptors (clothing colour / vehicle; never face identity). 30-day retention.';
create index if not exists appearance_embeddings_tenant_idx on public.appearance_embeddings (tenant_id, site_id, at desc);
create index if not exists appearance_embeddings_camera_idx on public.appearance_embeddings (camera_id, at desc);
create index if not exists appearance_embeddings_site_idx on public.appearance_embeddings (site_id);
create index if not exists appearance_embeddings_event_idx on public.appearance_embeddings (event_id) where event_id is not null;
create index if not exists appearance_embeddings_hnsw on public.appearance_embeddings using hnsw (embedding extensions.vector_cosine_ops);

-- Appearance similarity search, tenant scope passed by the gateway from the
-- authenticated principal (service role only; RLS also filters for clients).
create or replace function wm.search_appearance(p_tenant uuid, p_query extensions.vector(256), p_kind text, p_site uuid,
                                                p_cameras uuid[], p_from timestamptz, p_to timestamptz, p_limit int)
returns table (id uuid, track_id text, camera_id uuid, site_id uuid, event_id uuid, at timestamptz, score real, snapshot_key text, attributes jsonb)
language sql stable security invoker set search_path = public, extensions as $$
  select e.id, e.track_id, e.camera_id, e.site_id, e.event_id, e.at, (1 - (e.embedding <=> p_query))::real as score, e.snapshot_key, e.attributes
    from public.appearance_embeddings e
   where e.tenant_id = p_tenant and e.kind = p_kind
     and (p_site is null or e.site_id = p_site)
     and (p_cameras is null or cardinality(p_cameras) = 0 or e.camera_id = any (p_cameras))
     and (p_from is null or e.at >= p_from) and (p_to is null or e.at <= p_to)
   order by e.embedding <=> p_query
   limit least(greatest(coalesce(p_limit, 20), 1), 100)
$$;
revoke all on function wm.search_appearance(uuid, extensions.vector, text, uuid, uuid[], timestamptz, timestamptz, int) from public, anon;
grant execute on function wm.search_appearance(uuid, extensions.vector, text, uuid, uuid[], timestamptz, timestamptz, int) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 15. BL-16 billing exceptions, BL-20 image quality, BL-21 bandwidth usage
-- ---------------------------------------------------------------------------
create table if not exists public.billing_exceptions (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid not null,
  rule_key        text not null check (length(rule_key) between 1 and 64),
  erp_record_id   uuid references public.erp_records(id) on delete set null,
  bill_no         text not null check (length(bill_no) between 1 and 120),
  bill_at         timestamptz not null,
  amount_paise    bigint not null default 0,
  discount_pct    real,
  staff_name      text,
  counter         text,
  camera_id       uuid,
  clip_id         uuid,
  clip_from       timestamptz,
  clip_to         timestamptz,
  clock_offset_s  real,
  status          text not null default 'new' check (status in ('new','reviewed','flagged','dismissed')),
  reviewed_by     uuid references public.profiles(id) on delete set null,
  reviewed_at     timestamptz,
  note            text check (note is null or length(note) <= 1000),
  version         integer not null default 1 check (version >= 1),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (tenant_id, rule_key, bill_no),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete set null (camera_id)
);
create index if not exists billing_exceptions_site_idx on public.billing_exceptions (site_id, bill_at desc);
create index if not exists billing_exceptions_status_idx on public.billing_exceptions (tenant_id, status, bill_at desc);
create index if not exists billing_exceptions_erp_idx on public.billing_exceptions (erp_record_id) where erp_record_id is not null;
create index if not exists billing_exceptions_camera_idx on public.billing_exceptions (camera_id) where camera_id is not null;
create index if not exists billing_exceptions_clip_idx on public.billing_exceptions (clip_id) where clip_id is not null;
create index if not exists billing_exceptions_reviewer_idx on public.billing_exceptions (reviewed_by) where reviewed_by is not null;

create table if not exists public.camera_quality (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid not null,
  camera_id       uuid not null,
  score           real check (score is null or score between 0 and 100),
  sharpness       real,
  exposure        real,
  ir_ok           boolean,
  noise           real,
  blobs           integer not null default 0 check (blobs >= 0),
  status          text not null default 'unknown' check (status in ('good','fair','poor','unknown')),
  issues          text[] not null default '{}',
  snapshot_key    text check (snapshot_key is null or starts_with(snapshot_key, tenant_id::text || '/')),
  ticket_id       uuid,
  checked_at      timestamptz not null,
  created_at      timestamptz not null default now(),
  unique (tenant_id, camera_id, checked_at),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
create index if not exists camera_quality_camera_idx on public.camera_quality (camera_id, checked_at desc);
create index if not exists camera_quality_site_idx on public.camera_quality (site_id);
create index if not exists camera_quality_ticket_idx on public.camera_quality (ticket_id) where ticket_id is not null;

create table if not exists public.bandwidth_usage (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid not null,
  day                date not null,
  bytes              bigint not null default 0 check (bytes >= 0),
  uplink_kbps        real,
  level              integer not null default 0 check (level between 0 and 3),
  level_reason       text,
  reported_at        timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (tenant_id, site_id, day),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists bandwidth_usage_site_idx on public.bandwidth_usage (site_id, day desc);

-- ---------------------------------------------------------------------------
-- 16. BL-22 patrol rounds
-- ---------------------------------------------------------------------------
create table if not exists public.patrol_rounds (
  id                        uuid primary key default gen_random_uuid(),
  tenant_id                 uuid not null references public.tenants(id) on delete cascade,
  site_id                   uuid not null,
  night                     date not null,
  armed_from                timestamptz not null,
  armed_to                  timestamptz,
  compliance_pct            real check (compliance_pct is null or compliance_pct between 0 and 100),
  checkpoints               jsonb not null default '[]'::jsonb,
  guard_post_empty_minutes  integer not null default 0 check (guard_post_empty_minutes >= 0),
  sleeping_alerts           integer not null default 0 check (sleeping_alerts >= 0),
  alert_ids                 uuid[] not null default '{}',
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now(),
  unique (tenant_id, site_id, night),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists patrol_rounds_site_idx on public.patrol_rounds (site_id, night desc);

-- ---------------------------------------------------------------------------
-- 17. BL-23..26 / BL-31 logistics proof
-- ---------------------------------------------------------------------------
create table if not exists public.shipments (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid not null,
  lr_number        text check (lr_number is null or length(lr_number) <= 64),
  client_name      text check (client_name is null or length(client_name) <= 200),
  dock             text not null check (length(dock) between 1 and 64),
  direction        text not null check (direction in ('load','unload')),
  vehicle_plate    text check (vehicle_plate is null or vehicle_plate ~ '^[A-Z0-9]{4,12}$'),
  started_at       timestamptz not null,
  ended_at         timestamptz,
  matched_by       text not null default 'none' check (matched_by in ('erp','manual','none')),
  proof_status     text not null default 'pending' check (proof_status in ('pending','ready','sent','failed')),
  summary_clip_id  uuid,
  still_keys       text[] not null default '{}',
  case_count       integer check (case_count is null or case_count >= 0),
  auto_send        boolean not null default false,
  erp_record_id    uuid references public.erp_records(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists shipments_site_idx on public.shipments (site_id, started_at desc);
create index if not exists shipments_tenant_idx on public.shipments (tenant_id, started_at desc);
create index if not exists shipments_lr_idx on public.shipments (tenant_id, lr_number) where lr_number is not null;
create index if not exists shipments_erp_idx on public.shipments (erp_record_id) where erp_record_id is not null;
create index if not exists shipments_clip_idx on public.shipments (summary_clip_id) where summary_clip_id is not null;

create table if not exists public.shipment_shares (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  shipment_id   uuid not null,
  contact_name  text not null check (length(contact_name) between 1 and 120),
  phone_e164    text check (wm.is_e164(phone_e164)),
  email         text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  channel       text not null check (channel in ('whatsapp','email','link')),
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at    timestamptz not null,
  opened_at     timestamptz,
  opens         integer not null default 0 check (opens >= 0),
  revoked_at    timestamptz,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, shipment_id) references public.shipments (tenant_id, id) on delete cascade
);
create index if not exists shipment_shares_shipment_idx on public.shipment_shares (shipment_id, created_at desc);
create index if not exists shipment_shares_tenant_idx on public.shipment_shares (tenant_id);
create index if not exists shipment_shares_site_idx on public.shipment_shares (site_id);

-- vision-worker reads the active dock -> shipment mapping
create table if not exists public.dock_assignments (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  dock_key      text not null check (length(dock_key) between 1 and 64),
  shipment_id   uuid,
  shipment_ref  text check (shipment_ref is null or length(shipment_ref) <= 64),
  lr_number     text check (lr_number is null or length(lr_number) <= 64),
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, shipment_id) references public.shipments (tenant_id, id) on delete set null (shipment_id)
);
create index if not exists dock_assignments_site_idx on public.dock_assignments (site_id, dock_key) where active;
create index if not exists dock_assignments_tenant_idx on public.dock_assignments (tenant_id);
create index if not exists dock_assignments_shipment_idx on public.dock_assignments (shipment_id) where shipment_id is not null;
create unique index if not exists dock_assignments_active_uidx on public.dock_assignments (tenant_id, site_id, dock_key) where active;

create table if not exists public.packing_clips (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  camera_id     uuid not null,
  station_id    text not null check (length(station_id) between 1 and 64),
  station_name  text not null check (length(station_name) between 1 and 80),
  order_id      text not null check (length(order_id) between 1 and 120),
  scanned_at    timestamptz not null,
  clip_from     timestamptz not null,
  clip_to       timestamptz not null,
  clip_id       uuid,
  status        text not null default 'pending' check (status in ('pending','ready','expired')),
  source        text not null default 'scanner' check (source in ('scanner','erp_webhook','csv')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (tenant_id, station_id, order_id, scanned_at),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  constraint packing_clips_window check (clip_to > clip_from)
);
create index if not exists packing_clips_order_idx on public.packing_clips (tenant_id, order_id);
create index if not exists packing_clips_site_idx on public.packing_clips (site_id, scanned_at desc);
create index if not exists packing_clips_camera_idx on public.packing_clips (camera_id);
create index if not exists packing_clips_clip_idx on public.packing_clips (clip_id) where clip_id is not null;

create table if not exists public.weighbridge_tickets (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid not null,
  ticket_no        text not null check (length(ticket_no) between 1 and 64),
  plate            text not null check (plate ~ '^[A-Z0-9]{4,12}$'),
  weighed_at       timestamptz not null,
  gross_kg         real,
  tare_kg          real,
  net_kg           real,
  vehicle_seen_id  uuid references public.vehicles_seen(id) on delete set null,
  match            text not null default 'unmatched' check (match in ('matched','plate_mismatch','no_vehicle','double_weigh','unmatched')),
  alert_id         uuid,
  source           text not null default 'csv' check (source in ('csv','api')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, site_id, ticket_no),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists weighbridge_tickets_site_idx on public.weighbridge_tickets (site_id, weighed_at desc);
create index if not exists weighbridge_tickets_vehicle_idx on public.weighbridge_tickets (vehicle_seen_id) where vehicle_seen_id is not null;
create index if not exists weighbridge_tickets_alert_idx on public.weighbridge_tickets (alert_id) where alert_id is not null;

-- ---------------------------------------------------------------------------
-- 18. Zone analytics (BL-17 service times, BL-26 queues, BL-29 occupancy, footfall)
--     and camera heatmaps (vision-worker wm.event.heatmap)
-- ---------------------------------------------------------------------------
create table if not exists public.zone_metrics (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid not null,
  zone_id         uuid,
  camera_id       uuid,
  kind            text not null check (kind in ('queue','occupancy','service','footfall')),
  bucket_start    timestamptz not null,
  bucket_seconds  integer not null default 3600 check (bucket_seconds between 60 and 86400),
  max_count       integer not null default 0 check (max_count >= 0),
  avg_count       real not null default 0,
  entries         integer not null default 0 check (entries >= 0),
  exits           integer not null default 0 check (exits >= 0),
  visits          integer not null default 0 check (visits >= 0),
  avg_wait_s      real,
  p90_wait_s      real,
  median_greet_s  real,
  p90_greet_s     real,
  abandoned       integer not null default 0 check (abandoned >= 0),
  alerts          integer not null default 0 check (alerts >= 0),
  created_at      timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, zone_id) references public.zones (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
create unique index if not exists zone_metrics_uidx on public.zone_metrics (tenant_id, site_id, kind, coalesce(zone_id, '00000000-0000-0000-0000-000000000000'::uuid), bucket_start);
create index if not exists zone_metrics_site_idx on public.zone_metrics (site_id, kind, bucket_start desc);
create index if not exists zone_metrics_zone_idx on public.zone_metrics (zone_id) where zone_id is not null;
create index if not exists zone_metrics_camera_idx on public.zone_metrics (camera_id) where camera_id is not null;

create table if not exists public.camera_heatmaps (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  camera_id     uuid not null,
  window_start  timestamptz not null,
  window_end    timestamptz not null,
  payload       jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  unique (tenant_id, camera_id, window_start),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
create index if not exists camera_heatmaps_camera_idx on public.camera_heatmaps (camera_id, window_start desc);
create index if not exists camera_heatmaps_site_idx on public.camera_heatmaps (site_id);

-- ---------------------------------------------------------------------------
-- 19. BL-35 live shares, BL-36 placement, BL-38 watch-list
-- ---------------------------------------------------------------------------
create table if not exists public.live_shares (
  id                     uuid primary key default gen_random_uuid(),
  tenant_id              uuid not null references public.tenants(id) on delete cascade,
  camera_ids             uuid[] not null check (cardinality(camera_ids) between 1 and 16),
  label                  text check (label is null or length(label) <= 80),
  recipient_phone        text check (wm.is_e164(recipient_phone)),
  token_hash             text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  views                  integer not null default 0 check (views >= 0),
  last_viewer_ip_masked  text,
  last_viewed_at         timestamptz,
  created_by             uuid references public.profiles(id) on delete set null,
  created_at             timestamptz not null default now(),
  expires_at             timestamptz not null,
  revoked_at             timestamptz,
  revoked_by             uuid references public.profiles(id) on delete set null,
  constraint live_shares_window check (expires_at > created_at and expires_at - created_at <= interval '120 minutes')
);
create index if not exists live_shares_tenant_idx on public.live_shares (tenant_id, created_at desc);

create table if not exists public.placement_scores (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid not null,
  camera_id        uuid not null,
  pack             text not null check (length(pack) between 2 and 64),
  result           text not null check (result in ('pass','warn','fail')),
  reasons          jsonb not null default '[]'::jsonb,
  metrics          jsonb not null default '{}'::jsonb,
  override         boolean not null default false,
  override_reason  text check (override_reason is null or length(override_reason) <= 500),
  scored_by        uuid references public.profiles(id) on delete set null,
  scored_at        timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  constraint placement_override_reason check (not override or override_reason is not null)
);
create index if not exists placement_scores_site_idx on public.placement_scores (site_id, scored_at desc);
create index if not exists placement_scores_camera_idx on public.placement_scores (camera_id, pack, scored_at desc);
create index if not exists placement_scores_tenant_idx on public.placement_scores (tenant_id);
create index if not exists placement_scores_by_idx on public.placement_scores (scored_by) where scored_by is not null;

create table if not exists public.watchlist_entries (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  incident_id  uuid not null,
  label        text not null check (length(label) between 1 and 80),
  reason       text not null check (length(reason) between 5 and 500),
  photo_keys   text[] not null default '{}',
  status       text not null default 'active' check (status in ('active','expired','removed')),
  matches      integer not null default 0 check (matches >= 0),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  updated_at   timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, incident_id) references public.incidents (tenant_id, id) on delete cascade,
  constraint watchlist_entries_window check (expires_at <= created_at + interval '180 days')
);
create index if not exists watchlist_entries_tenant_idx on public.watchlist_entries (tenant_id, status);
create index if not exists watchlist_entries_incident_idx on public.watchlist_entries (incident_id);

create table if not exists public.watchlist_matches (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  entry_id      uuid not null,
  camera_id     uuid not null,
  at            timestamptz not null,
  score         real not null check (score between 0 and 1),
  snapshot_key  text check (snapshot_key is null or starts_with(snapshot_key, tenant_id::text || '/')),
  review        text not null default 'pending' check (review in ('pending','confirmed','rejected')),
  reviewed_by   uuid references public.profiles(id) on delete set null,
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, entry_id) references public.watchlist_entries (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade
);
create index if not exists watchlist_matches_tenant_idx on public.watchlist_matches (tenant_id, at desc);
create index if not exists watchlist_matches_entry_idx on public.watchlist_matches (entry_id);
create index if not exists watchlist_matches_site_idx on public.watchlist_matches (site_id);
create index if not exists watchlist_matches_camera_idx on public.watchlist_matches (camera_id);
create index if not exists watchlist_matches_reviewer_idx on public.watchlist_matches (reviewed_by) where reviewed_by is not null;

-- ---------------------------------------------------------------------------
-- 20. BL-43 crime alerts, BL-42 operator queue
-- ---------------------------------------------------------------------------
create table if not exists public.crime_alerts (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,  -- author tenant
  author_id        uuid references public.profiles(id) on delete set null,
  title            text not null check (length(title) between 5 and 160),
  body             text not null check (length(body) between 10 and 2000),
  plates           text[] not null default '{}',
  district         text check (district is null or length(district) <= 80),
  occurred_at      timestamptz,
  still_keys       text[] not null default '{}',
  status           text not null default 'pending' check (status in ('pending','published','rejected','expired')),
  moderated_by     uuid references public.profiles(id) on delete set null,
  moderated_at     timestamptz,
  moderation_note  text check (moderation_note is null or length(moderation_note) <= 500),
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default now() + interval '30 days',
  updated_at       timestamptz not null default now()
);
comment on table public.crime_alerts is 'BL-43 association crime alerts. RLS: author tenant only; the published cross-tenant feed is served by the gateway with the author masked.';
create index if not exists crime_alerts_tenant_idx on public.crime_alerts (tenant_id, created_at desc);
create index if not exists crime_alerts_status_idx on public.crime_alerts (status, created_at desc);
create index if not exists crime_alerts_moderator_idx on public.crime_alerts (moderated_by) where moderated_by is not null;

create table if not exists public.operator_queue_items (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid not null,
  alert_id         uuid not null,
  severity         public.severity not null,
  priority         integer not null default 0,
  sla_due_at       timestamptz not null,
  status           text not null default 'waiting' check (status in ('waiting','claimed','done')),
  claimed_by       uuid references public.profiles(id) on delete set null,
  claimed_at       timestamptz,
  disposition      text check (disposition is null or disposition in ('false_alarm','real_police_called','real_owner_handled','test','no_response','other')),
  note             text check (note is null or length(note) <= 2000),
  talk_down        boolean,
  called_customer  boolean,
  disposed_by      uuid references public.profiles(id) on delete set null,
  disposed_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, alert_id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists operator_queue_open_idx on public.operator_queue_items (status, priority desc, created_at) where status <> 'done';
create index if not exists operator_queue_site_idx on public.operator_queue_items (site_id);
create index if not exists operator_queue_alert_idx on public.operator_queue_items (alert_id);
create index if not exists operator_queue_claimed_idx on public.operator_queue_items (claimed_by) where claimed_by is not null;
create index if not exists operator_queue_disposed_idx on public.operator_queue_items (disposed_by) where disposed_by is not null;

-- ---------------------------------------------------------------------------
-- 21. BL-41 access events, BL-40 edge boxes
-- ---------------------------------------------------------------------------
create table if not exists public.access_events (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  site_id      uuid not null,
  source       text not null check (source in ('access_control','biometric','alarm_panel')),
  vendor       text not null check (length(vendor) between 1 and 64),
  kind         text not null check (kind in ('door_open','door_forced','door_held','punch','arm','disarm','alarm')),
  door         text check (door is null or length(door) <= 120),
  person_ref   text check (person_ref is null or length(person_ref) <= 120),
  at           timestamptz not null,
  camera_id    uuid,
  clip_id      uuid,
  alert_id     uuid,
  external_id  text check (external_id is null or length(external_id) <= 128),
  created_at   timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete set null (camera_id)
);
create index if not exists access_events_site_idx on public.access_events (site_id, at desc);
create index if not exists access_events_tenant_idx on public.access_events (tenant_id, at desc);
create index if not exists access_events_camera_idx on public.access_events (camera_id) where camera_id is not null;
create index if not exists access_events_clip_idx on public.access_events (clip_id) where clip_id is not null;
create index if not exists access_events_alert_idx on public.access_events (alert_id) where alert_id is not null;
create unique index if not exists access_events_external_uidx on public.access_events (tenant_id, vendor, external_id) where external_id is not null;

create table if not exists public.edge_boxes (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  serial        text not null unique check (length(serial) between 3 and 64),
  model         text not null check (length(model) between 1 and 64),
  status        text not null default 'offline' check (status in ('online','offline','syncing')),
  version       text,
  last_seen_at  timestamptz,
  queue_events  integer not null default 0 check (queue_events >= 0),
  queue_bytes   bigint not null default 0 check (queue_bytes >= 0),
  sms_fallback  boolean not null default false,
  gpu_util_pct  real check (gpu_util_pct is null or gpu_util_pct between 0 and 100),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists edge_boxes_site_idx on public.edge_boxes (site_id);
create index if not exists edge_boxes_tenant_idx on public.edge_boxes (tenant_id, status);

-- ---------------------------------------------------------------------------
-- 22. ai-brain additions (contracts/additions/ai-brain.md §6)
-- ---------------------------------------------------------------------------
create table if not exists public.assistant_pending_actions (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  token        text not null check (length(token) between 4 and 128),
  payload      jsonb not null,
  expires_at   timestamptz not null,
  consumed_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (tenant_id, user_id)
);
comment on table public.assistant_pending_actions is 'ai-brain: one pending risky-action confirmation per user (5 min). Service-only.';
create index if not exists assistant_pending_actions_user_idx on public.assistant_pending_actions (user_id);
create index if not exists assistant_pending_actions_expiry_idx on public.assistant_pending_actions (expires_at) where consumed_at is null;

create table if not exists public.duty_check_configs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  site_id     uuid not null,
  kind        text not null check (kind in ('watchman','closing')),
  enabled     boolean not null default true,
  config      jsonb not null default '{}'::jsonb,
  updated_by  uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (tenant_id, site_id, kind),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists duty_check_configs_site_idx on public.duty_check_configs (site_id);

create table if not exists public.duty_check_runs (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid not null,
  kind               text not null check (kind in ('watchman','closing')),
  slot_at            timestamptz not null,
  due_at             timestamptz not null,
  status             text not null default 'pending' check (status in ('pending','ok','issue','missed')),
  sent_at            timestamptz,
  responder_user_id  uuid references public.profiles(id) on delete set null,
  responded_at       timestamptz,
  note               text check (note is null or length(note) <= 1000),
  payload            jsonb not null default '{}'::jsonb,
  created_at         timestamptz not null default now(),
  unique (tenant_id, site_id, kind, slot_at),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists duty_check_runs_due_idx on public.duty_check_runs (due_at) where status = 'pending';
create index if not exists duty_check_runs_site_idx on public.duty_check_runs (site_id, slot_at desc);
create index if not exists duty_check_runs_responder_idx on public.duty_check_runs (responder_user_id) where responder_user_id is not null;

create table if not exists public.prompt_rule_vlm_spend (
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  day         date not null,
  paise       bigint not null default 0 check (paise >= 0),
  calls       integer not null default 0 check (calls >= 0),
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, day)
);

-- ---------------------------------------------------------------------------
-- 23. Triggers (updated_at + audit for configuration tables)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['site_configs','tenant_configs','rule_test_jobs','status_incidents','face_enrolment_jobs','plan_change_requests',
                           'payment_links','model_versions','inventory_items','recorder_health','suppression_rules','alert_threads',
                           'checklist_runs','periodic_certificates','camera_privacy','emergency_drills','deterrence_outputs','synopsis_reels',
                           'billing_exceptions','bandwidth_usage','patrol_rounds','shipments','dock_assignments','packing_clips',
                           'weighbridge_tickets','watchlist_entries','crime_alerts','operator_queue_items','edge_boxes','duty_check_configs',
                           'prompt_rule_vlm_spend'] loop
    if not exists (select 1 from pg_trigger where tgname = 'trg_public_' || t || '_updated_at') then
      perform wm.add_updated_at_trigger('public.' || t);
    end if;
  end loop;
  foreach t in array array['site_configs','tenant_configs','suppression_rules','alert_snoozes','camera_privacy','deterrence_outputs',
                           'live_shares','watchlist_entries','crime_alerts','model_versions','evidence_certificates','operator_queue_items',
                           'duty_check_configs'] loop
    if not exists (select 1 from pg_trigger where tgname = 'trg_' || t || '_audit') then
      execute format('create trigger %I after insert or update or delete on public.%I for each row execute function wm.audit_row_change()', 'trg_' || t || '_audit', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 24. RLS
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['site_configs','tenant_configs','media_sessions','rule_test_jobs','user_sessions','status_incidents',
                           'face_enrolment_jobs','plan_change_requests','payment_links','model_versions','inventory_items','escrow_objects',
                           'recorder_health','suppression_rules','alert_snoozes','alert_threads','checklist_runs','evidence_certificates',
                           'periodic_certificates','privacy_intake_codes','camera_privacy','emergency_drills','deterrence_outputs',
                           'deterrence_messages','deterrence_triggers','synopsis_reels','appearance_embeddings','billing_exceptions',
                           'camera_quality','bandwidth_usage','patrol_rounds','shipments','shipment_shares','dock_assignments','packing_clips',
                           'weighbridge_tickets','zone_metrics','camera_heatmaps','live_shares','placement_scores','watchlist_entries',
                           'watchlist_matches','crime_alerts','operator_queue_items','access_events','edge_boxes','assistant_pending_actions',
                           'duty_check_configs','duty_check_runs','prompt_rule_vlm_spend'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
  end loop;
end $$;

-- site-scoped tables (client writes only where a UI writes through PostgREST; the gateway uses the service role)
select wm._std_policies('site_configs',          'site:read',        'site:write',   'site_id');
select wm._std_policies('media_sessions',        'camera:read',      null,           'site_id');
select wm._std_policies('rule_test_jobs',        'rule:read',        null,           'site_id');
select wm._std_policies('face_enrolment_jobs',   'staff:read',       null,           'site_id');
select wm._std_policies('escrow_objects',        'clip:read',        null,           'site_id');
select wm._std_policies('recorder_health',       'camera:read',      null,           'site_id');
select wm._std_policies('suppression_rules',     'rule:read',        null,           'site_id');
select wm._std_policies('alert_snoozes',         'alert:read',       null,           'site_id');
select wm._std_policies('alert_threads',         'alert:read',       null,           'site_id');
select wm._std_policies('checklist_runs',        'event:read',       null,           'site_id');
select wm._std_policies('evidence_certificates', 'evidence:read',    null,           'site_id');
select wm._std_policies('periodic_certificates', 'report:read',      null,           'site_id');
select wm._std_policies('privacy_intake_codes',  'retention:read',   null,           'site_id');
select wm._std_policies('camera_privacy',        'zone:read',        null,           'site_id');
select wm._std_policies('emergency_drills',      'emergency:read',   null,           'site_id');
select wm._std_policies('deterrence_outputs',    'camera:read',      'camera:write', 'site_id');
select wm._std_policies('deterrence_triggers',   'camera:read',      null,           'site_id');
select wm._std_policies('synopsis_reels',        'clip:read',        null,           'site_id');
select wm._std_policies('appearance_embeddings', 'event:read',       null,           'site_id');
select wm._std_policies('billing_exceptions',    'report:read',      null,           'site_id');
select wm._std_policies('camera_quality',        'camera:read',      null,           'site_id');
select wm._std_policies('bandwidth_usage',       'site:read',        null,           'site_id');
select wm._std_policies('patrol_rounds',         'event:read',       null,           'site_id');
select wm._std_policies('shipments',             'vehicle:read',     null,           'site_id');
select wm._std_policies('shipment_shares',       'vehicle:read',     null,           'site_id');
select wm._std_policies('dock_assignments',      'vehicle:read',     null,           'site_id');
select wm._std_policies('packing_clips',         'clip:read',        null,           'site_id');
select wm._std_policies('weighbridge_tickets',   'vehicle:read',     null,           'site_id');
select wm._std_policies('zone_metrics',          'report:read',      null,           'site_id');
select wm._std_policies('camera_heatmaps',       'report:read',      null,           'site_id');
select wm._std_policies('placement_scores',      'site:read',        null,           'site_id');
select wm._std_policies('watchlist_matches',     'incident:read',    null,           'site_id');
select wm._std_policies('operator_queue_items',  'alert:read',       null,           'site_id');
select wm._std_policies('access_events',         'event:read',       null,           'site_id');
select wm._std_policies('edge_boxes',            'site:read',        null,           'site_id');
select wm._std_policies('duty_check_configs',    'site:read',        null,           'site_id');
select wm._std_policies('duty_check_runs',       'site:read',        null,           'site_id');
-- tenant-level tables
select wm._std_policies('plan_change_requests',  'billing:read',     null,           null);
select wm._std_policies('payment_links',         'billing:read',     null,           null);
select wm._std_policies('live_shares',           'camera:live_view', null,           null);
select wm._std_policies('watchlist_entries',     'incident:read',    null,           null);
select wm._std_policies('crime_alerts',          'alert:read',       null,           null);
select wm._std_policies('prompt_rule_vlm_spend', 'ai_config:read',   null,           null);

-- tenant_configs: each kind has its own read permission
create policy tenant_configs_select on public.tenant_configs for select to authenticated using (
  (kind = 'billing_exception_rules' and ((select wm.has_global('integration:read')) or tenant_id = any ((select wm.tenants_with('integration:read'))::uuid[])))
  or (kind = 'packing_stations' and ((select wm.has_global('camera:read')) or tenant_id = any ((select wm.tenants_with('camera:read'))::uuid[])))
  or (kind = 'emergency' and ((select wm.has_global('emergency:read')) or tenant_id = any ((select wm.tenants_with('emergency:read'))::uuid[])))
  or (kind = 'sso' and ((select wm.has_global('role:manage')) or tenant_id = any ((select wm.tenants_with('role:manage'))::uuid[]))));

-- deterrence messages: built-in catalogue to every signed-in user, custom ones per tenant
create policy deterrence_messages_select on public.deterrence_messages for select to authenticated using (
  tenant_id is null or (select wm.has_global('camera:read')) or tenant_id = any ((select wm.tenants_with('camera:read'))::uuid[]));

-- dealer inventory: owning dealer (dealer:read / survey:read), platform staff, and the tenant once installed (site:read)
create policy inventory_items_select on public.inventory_items for select to authenticated using (
  (select wm.has_global('dealer:read')) or dealer_id = any ((select wm.dealers_with('dealer:read'))::uuid[])
  or dealer_id = any ((select wm.dealers_with('survey:read'))::uuid[])
  or (tenant_id is not null and (tenant_id = any ((select wm.tenants_with('site:read'))::uuid[]) or site_id = any ((select wm.sites_with('site:read'))::uuid[]))));

-- self sessions: own rows only
create policy user_sessions_select on public.user_sessions for select to authenticated using (user_id = (select auth.uid()));

-- platform status: any signed-in user; the registry: platform staff only
create policy status_incidents_select on public.status_incidents for select to authenticated using (true);
create policy model_versions_select on public.model_versions for select to authenticated using ((select wm.is_platform_staff()));

-- ai-brain pending confirmations: service role only (no client policy => no client access)
revoke all on public.assistant_pending_actions from authenticated;

-- ---------------------------------------------------------------------------
-- 25. Built-in deterrence messages (catalogue, idempotent)
-- ---------------------------------------------------------------------------
insert into public.deterrence_messages (id, tenant_id, name, language, duration_s, audio_key, builtin) values
  ('0d7e0000-0000-4000-8000-000000000001', null, '{"en":"You are being recorded. Leave now.","ta":"நீங்கள் பதிவு செய்யப்படுகிறீர்கள். உடனே வெளியேறவும்."}', 'en', 6, 'builtin/deterrence/recorded_leave_en.mp3', true),
  ('0d7e0000-0000-4000-8000-000000000002', null, '{"en":"You are being recorded. Leave now.","ta":"நீங்கள் பதிவு செய்யப்படுகிறீர்கள். உடனே வெளியேறவும்."}', 'ta', 7, 'builtin/deterrence/recorded_leave_ta.mp3', true),
  ('0d7e0000-0000-4000-8000-000000000003', null, '{"en":"Police have been informed.","ta":"காவல்துறைக்கு தகவல் தெரிவிக்கப்பட்டுள்ளது."}', 'en', 4, 'builtin/deterrence/police_informed_en.mp3', true),
  ('0d7e0000-0000-4000-8000-000000000004', null, '{"en":"Police have been informed.","ta":"காவல்துறைக்கு தகவல் தெரிவிக்கப்பட்டுள்ளது."}', 'ta', 5, 'builtin/deterrence/police_informed_ta.mp3', true)
on conflict (id) do nothing;
