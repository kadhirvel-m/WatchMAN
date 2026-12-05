-- =============================================================================
-- Contract v1.2 alignment with the final service additions
-- (contracts/additions/{stream-gateway,vision-worker,ai-brain,notifier}.md).
--
--   1. vision-worker loader columns that existed in its select but not in the
--      migrations (zones.group_key / in_direction, cameras.role / priority /
--      day_night / detector) and the new zone kinds.
--   2. stream-gateway: arm state source of truth on sites (armed_until,
--      armed_reason; re-sent to every shard), escrow manifest columns.
--   3. vision-worker: suppression note, dock assignment lifecycle, latest
--      quality report fields, appearance record fields.
--   4. notifier: alert_threads carries the incident ack action (BL-06 threads
--      ARE the notifier incidents of wm.alert.incident.<tenant>).
--   5. feature flags appearance_search / custom_rule_vlm_cap_paise (off).
-- =============================================================================

-- 1. zones / cameras loader columns ------------------------------------------
alter table public.zones   add column if not exists group_key    text check (group_key is null or length(group_key) between 1 and 64);
alter table public.zones   add column if not exists in_direction smallint not null default 1 check (in_direction in (-1, 1));
alter table public.cameras add column if not exists role      text check (role is null or length(role) between 1 and 40);
alter table public.cameras add column if not exists priority  integer not null default 0 check (priority between 0 and 100);
alter table public.cameras add column if not exists day_night text check (day_night is null or day_night in ('auto','day','night'));
alter table public.cameras add column if not exists detector  text check (detector is null or length(detector) between 1 and 64);
comment on column public.zones.group_key is 'vision-worker: counter / dock grouping key (dock_assignments.dock_key may name it)';
comment on column public.zones.in_direction is 'vision-worker: +1/-1 orientation of a line zone (entry direction)';

alter table public.zones drop constraint if exists zones_kind_check;
alter table public.zones add constraint zones_kind_check check (kind in (
  'entrance','door_line','counter_staff','counter_customer','counter_surface','safe','workshop',
  'restricted','staff_area','gate_lane','gate_line','dock','dock_door_line','yard','parking','walkway','perimeter','custom',
  -- vision-worker v1.2 kinds
  'shutter','dock_door','queue','guard','checkpoint','seal','display','outside','privacy_mask'));

-- 2. stream-gateway -------------------------------------------------------------
alter table public.sites add column if not exists armed_until  timestamptz;
alter table public.sites add column if not exists armed_reason text check (armed_reason is null or length(armed_reason) <= 200);
comment on column public.sites.armed is
  'Arm override (null = follow the schedule). Source of truth for stream-gateway PUT /v1/sites/{id}/arm-state; the gateway re-sends it to every shard on change and every 5 minutes (shard state is in memory).';

alter table public.escrow_objects add column if not exists hint_kind   text check (hint_kind is null or length(hint_kind) <= 64);
alter table public.escrow_objects add column if not exists uploaded_at timestamptz;
alter table public.escrow_objects drop constraint if exists escrow_objects_trigger_check;
alter table public.escrow_objects add constraint escrow_objects_trigger_check
  check (trigger in ('critical_alert','armed_buffer','recorder_offline','emergency','override','schedule','hint'));
comment on table public.escrow_objects is
  'BL-01 write-once evidence objects. id = stream-gateway object_id (wm.event.escrow manifest, inserted idempotently).';

-- 3. vision-worker -----------------------------------------------------------------
alter table public.suppression_rules add column if not exists note text check (note is null or length(note) <= 500);

alter table public.dock_assignments add column if not exists assigned_at timestamptz not null default now();
alter table public.dock_assignments add column if not exists released_at timestamptz;
create unique index if not exists dock_assignments_active_key on public.dock_assignments (site_id, dock_key) where active;

alter table public.camera_quality add column if not exists overall          real check (overall is null or overall between 0 and 1);
alter table public.camera_quality add column if not exists scores           jsonb not null default '{}'::jsonb;
alter table public.camera_quality add column if not exists profile          text check (profile is null or profile in ('day','night'));
alter table public.camera_quality add column if not exists obstructed_cells integer[] not null default '{}';

alter table public.appearance_embeddings add column if not exists first_seen_at timestamptz;
alter table public.appearance_embeddings add column if not exists samples       integer not null default 1 check (samples >= 1);
create index if not exists appearance_embeddings_retention_idx on public.appearance_embeddings (created_at);

-- 4. notifier incidents ----------------------------------------------------------------
alter table public.alert_threads add column if not exists ack_action text check (ack_action is null or ack_action in ('ack','false_alarm','real_incident','resolve'));
comment on table public.alert_threads is
  'BL-06 incident threads = notifier incidents (wm.alert.incident.<tenant>, id = incident_id). alerts.thread_id links the children.';

-- 5. feature flags (global defaults, off) ---------------------------------------------------
insert into public.feature_flags (key, tenant_id, enabled, value, description)
select k, null, false, v, d from (values
  ('appearance_search', 'null'::jsonb, 'BL-15 opt-in appearance search (vision-worker embeddings; rows deleted when turned off)'),
  ('custom_rule_vlm_cap_paise', '{"value": 5000}'::jsonb, 'BL-11 per-tenant daily VLM cap for custom prompt rules'),
  ('watchlist.enabled', 'null'::jsonb, 'BL-38 face watch-list (DPIA required; off by default)')
) as f(k, v, d)
where not exists (select 1 from public.feature_flags ff where ff.key = f.k and ff.tenant_id is null);

-- 6. stream-gateway health.bandwidth is per (site, shard): keep one row per
--    shard and sum them for the site view.
alter table public.bandwidth_usage add column if not exists shard integer not null default 0 check (shard between 0 and 255);
alter table public.bandwidth_usage drop constraint if exists bandwidth_usage_tenant_id_site_id_day_key;
create unique index if not exists bandwidth_usage_site_day_shard_key on public.bandwidth_usage (tenant_id, site_id, day, shard);
