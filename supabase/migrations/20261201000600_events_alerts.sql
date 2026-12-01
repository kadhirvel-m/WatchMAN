-- =============================================================================
-- WatchMAN 0006 — partition helpers, events (monthly partitions), embeddings,
-- alerts + recipients/deliveries/acks, clips (sha256 evidence), evidence packs,
-- in-app notifications
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Monthly range-partition maintenance.
-- Creates partitions <parent>_pYYYYMM for [month_start, month_start+1 month)
-- from p_months_back..p_months_ahead. Rows that landed in the DEFAULT partition
-- for a range being created are moved into the new partition first, so the
-- default partition can never block partition creation.
-- ---------------------------------------------------------------------------
create or replace function wm.ensure_monthly_partitions(p_parent regclass, p_months_back int default 1, p_months_ahead int default 3)
returns int
language plpgsql security definer set search_path = '' as $$
declare
  v_schema text; v_table text; v_key text; v_default text;
  m date; v_from timestamptz; v_to timestamptz; v_part text; v_created int := 0;
begin
  select n.nspname, c.relname into v_schema, v_table
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.oid = p_parent;
  select a.attname into v_key
    from pg_partitioned_table pt
    join pg_attribute a on a.attrelid = pt.partrelid and a.attnum = pt.partattrs[0]
   where pt.partrelid = p_parent;
  if v_key is null then raise exception '% is not range partitioned', p_parent; end if;
  v_default := v_table || '_default';

  for m in select generate_series(date_trunc('month', now() at time zone 'UTC')::date - make_interval(months => p_months_back),
                                  date_trunc('month', now() at time zone 'UTC')::date + make_interval(months => p_months_ahead),
                                  interval '1 month')::date
  loop
    v_part := format('%s_p%s', v_table, to_char(m, 'YYYYMM'));
    continue when to_regclass(format('%I.%I', v_schema, v_part)) is not null;
    v_from := (m::timestamp at time zone 'UTC');
    v_to   := ((m + interval '1 month')::timestamp at time zone 'UTC');
    execute format('create table %I.%I (like %I.%I including defaults including constraints)', v_schema, v_part, v_schema, v_table);
    if to_regclass(format('%I.%I', v_schema, v_default)) is not null then
      perform set_config('wm.partition_maintenance', 'on', true);
      execute format('with moved as (delete from %I.%I where %I >= $1 and %I < $2 returning *) insert into %I.%I select * from moved',
                     v_schema, v_default, v_key, v_key, v_schema, v_part) using v_from, v_to;
      perform set_config('wm.partition_maintenance', 'off', true);
    end if;
    execute format('alter table %I.%I attach partition %I.%I for values from (%L) to (%L)',
                   v_schema, v_table, v_schema, v_part, v_from, v_to);
    -- partitions must never be reachable directly by API roles (RLS lives on the parent)
    execute format('alter table %I.%I enable row level security', v_schema, v_part);
    execute format('revoke all on %I.%I from public', v_schema, v_part);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke all on %I.%I from anon, authenticated', v_schema, v_part);
    end if;
    v_created := v_created + 1;
  end loop;
  return v_created;
end $$;

-- Drop whole monthly partitions strictly older than p_keep_months (used for
-- audit_logs / chat_messages where retention is uniform). Never touches the
-- default partition.
create or replace function wm.drop_old_partitions(p_parent regclass, p_keep_months int)
returns int
language plpgsql security definer set search_path = '' as $$
declare r record; v_cut date; v_dropped int := 0; v_suffix text;
begin
  if p_keep_months < 1 then raise exception 'p_keep_months must be >= 1'; end if;
  v_cut := (date_trunc('month', now() at time zone 'UTC') - make_interval(months => p_keep_months))::date;
  for r in select c.oid::regclass as part, c.relname
             from pg_inherits i join pg_class c on c.oid = i.inhrelid
            where i.inhparent = p_parent and c.relname ~ '_p[0-9]{6}$'
  loop
    v_suffix := right(r.relname, 6);
    if to_date(v_suffix, 'YYYYMM') < v_cut then
      perform set_config('wm.partition_maintenance', 'on', true);
      execute format('alter table %s detach partition %s', p_parent, r.part);
      execute format('drop table %s', r.part);
      perform set_config('wm.partition_maintenance', 'off', true);
      v_dropped := v_dropped + 1;
    end if;
  end loop;
  return v_dropped;
end $$;

-- ---------------------------------------------------------------------------
-- Events (contracts: event.detected). PK includes the partition key; the
-- gateway upserts idempotently with ON CONFLICT (id, started_at) (A06).
-- ---------------------------------------------------------------------------
create table public.events (
  id                  uuid not null default wm.uuid_v7(),
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  site_id             uuid not null,
  camera_id           uuid not null,
  rule_id             text not null references public.rule_definitions(id),
  pack                text not null,
  severity            public.severity not null,
  started_at          timestamptz not null,
  ended_at            timestamptz,
  detected_at         timestamptz not null,
  received_at         timestamptz not null default now(),       -- V07: gateway receive time is truth
  confidence          real check (confidence between 0 and 1),
  verification_status public.verification_status not null default 'pending',
  verification        jsonb not null default '{}'::jsonb,
  zone_ids            uuid[] not null default '{}',
  objects             jsonb not null default '[]'::jsonb check (jsonb_typeof(objects) = 'array'),
  attributes          jsonb not null default '{}'::jsonb check (jsonb_typeof(attributes) = 'object'),
  snapshot_key        text,
  clip_request_id     uuid,
  caption             text,
  feedback            text check (feedback in ('ok','real_incident','false_alarm')),
  is_shadow           boolean not null default false,
  legal_hold          boolean not null default false,
  anonymised_at       timestamptz,
  trace_id            text,
  schema_version      smallint not null default 1,
  primary key (id, started_at),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  constraint events_time_order check (ended_at is null or ended_at >= started_at),
  constraint events_snapshot_prefix check (snapshot_key is null or starts_with(snapshot_key, tenant_id::text || '/'))
) partition by range (started_at);
comment on table public.events is 'Detected events, monthly range partitions on started_at. Idempotent upsert key: (id, started_at).';

create index events_started_brin   on public.events using brin (started_at) with (pages_per_range = 32);
create index events_tenant_time    on public.events (tenant_id, started_at desc);
create index events_camera_time    on public.events (camera_id, started_at desc);
create index events_site_time      on public.events (site_id, started_at desc);
create index events_rule_time      on public.events (tenant_id, rule_id, started_at desc);
create index events_attributes_gin on public.events using gin (attributes jsonb_path_ops);
create index events_plate_idx      on public.events (tenant_id, (attributes ->> 'plate'), started_at desc) where attributes ? 'plate';
create index events_id_idx         on public.events (id);
create index events_legal_hold     on public.events (tenant_id) where legal_hold;

-- No DEFAULT partition on events on purpose: rows are referenced by FKs
-- (alerts, clips, embeddings), so they can never be moved between partitions.
-- Partitions are pre-created 6 months ahead by wm.maintain_partitions() (daily);
-- the gateway clamps started_at into [received_at - 30 days, received_at + 5 min]
-- (V07 clock skew) so an out-of-range insert is a hard, visible error.
select wm.ensure_monthly_partitions('public.events'::regclass, 2, 6);

-- ---------------------------------------------------------------------------
-- Event embeddings (pgvector 768, HNSW cosine) for natural-language search
-- ---------------------------------------------------------------------------
create table public.event_embeddings (
  event_id         uuid not null,
  event_started_at timestamptz not null,
  model            text not null default 'default',
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid not null,
  camera_id        uuid not null,
  rule_id          text not null,
  caption          text,
  locale           public.locale not null default 'en',
  embedding        extensions.vector(768) not null,
  created_at       timestamptz not null default now(),
  primary key (event_id, model),
  foreign key (event_id, event_started_at) references public.events (id, started_at) on delete cascade
);
create index event_embeddings_hnsw on public.event_embeddings using hnsw (embedding extensions.vector_cosine_ops) with (m = 16, ef_construction = 64);
create index event_embeddings_tenant_time on public.event_embeddings (tenant_id, event_started_at desc);
create index event_embeddings_caption_trgm on public.event_embeddings using gin (caption extensions.gin_trgm_ops);

-- Tenant-scoped semantic search. SECURITY INVOKER: RLS on event_embeddings
-- still applies, and the explicit tenant filter keeps the query honest (A03).
create or replace function public.search_events(
  p_tenant_id uuid,
  p_query extensions.vector(768),
  p_limit int default 20,
  p_from timestamptz default null,
  p_to timestamptz default null,
  p_site_ids uuid[] default null,
  p_camera_ids uuid[] default null,
  p_min_similarity real default 0.0
) returns table (event_id uuid, event_started_at timestamptz, site_id uuid, camera_id uuid, rule_id text, caption text, similarity real)
language plpgsql stable security invoker set search_path = '' as $$
begin
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception 'p_limit must be between 1 and 200' using errcode = 'check_violation';
  end if;
  return query
  select e.event_id, e.event_started_at, e.site_id, e.camera_id, e.rule_id, e.caption,
         (1 - (e.embedding operator(extensions.<=>) p_query))::real as similarity
    from public.event_embeddings e
   where e.tenant_id = p_tenant_id
     and (p_from is null or e.event_started_at >= p_from)
     and (p_to is null or e.event_started_at < p_to)
     and (p_site_ids is null or e.site_id = any (p_site_ids))
     and (p_camera_ids is null or e.camera_id = any (p_camera_ids))
     and (1 - (e.embedding operator(extensions.<=>) p_query)) >= p_min_similarity
   order by e.embedding operator(extensions.<=>) p_query
   limit p_limit;
end $$;

-- ---------------------------------------------------------------------------
-- Clips (contracts: cmd.clip.request / cmd.clip.ready); sha256 is immutable (P08)
-- ---------------------------------------------------------------------------
create table public.clips (
  id                uuid primary key default gen_random_uuid(),   -- = request_id
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  site_id           uuid not null,
  camera_id         uuid not null,
  event_id          uuid,
  event_started_at  timestamptz,
  from_ts           timestamptz not null,
  to_ts             timestamptz not null,
  quality           public.clip_quality not null default 'main',
  reason            text not null check (reason in ('event','manual','assistant','evidence')),
  status            public.clip_status not null default 'requested',
  storage_bucket    text not null default 'clips' check (storage_bucket = 'clips'),
  storage_key       text,
  duration_s        numeric(6,2) check (duration_s >= 0),
  size_bytes        bigint check (size_bytes >= 0),
  sha256            text check (sha256 ~ '^[0-9a-f]{64}$'),
  error             text,
  requested_by      uuid references public.profiles(id) on delete set null,
  legal_hold        boolean not null default false,
  expires_at        timestamptz,
  ready_at          timestamptz,
  purged_at         timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  foreign key (event_id, event_started_at) references public.events (id, started_at) on delete set null (event_id, event_started_at),
  constraint clips_window check (to_ts > from_ts and to_ts - from_ts <= interval '120 seconds'),
  constraint clips_key_prefix check (storage_key is null or starts_with(storage_key, tenant_id::text || '/')),
  constraint clips_ready_has_hash check (status not in ('ok','partial') or (storage_key is not null and sha256 is not null))
);
create index clips_event_idx on public.clips (event_id) where event_id is not null;
create index clips_camera_time on public.clips (camera_id, from_ts desc);
create index clips_tenant_time_brin on public.clips using brin (created_at);
create index clips_expiry_idx on public.clips (expires_at) where purged_at is null and not legal_hold;

create or replace function wm.protect_clip_hash() returns trigger
language plpgsql as $$
begin
  if old.sha256 is not null and new.sha256 is distinct from old.sha256 then
    raise exception 'clip sha256 is immutable once recorded (P08)' using errcode = 'integrity_constraint_violation';
  end if;
  if old.storage_key is not null and new.storage_key is distinct from old.storage_key and new.status <> 'purged' then
    raise exception 'clip storage_key is immutable once recorded (P08)' using errcode = 'integrity_constraint_violation';
  end if;
  return new;
end $$;
create trigger trg_clips_protect_hash before update on public.clips for each row execute function wm.protect_clip_hash();

-- ---------------------------------------------------------------------------
-- Evidence packs (P08: signed manifest of clips + hashes)
-- ---------------------------------------------------------------------------
create table public.evidence_packs (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid,
  title            text not null,
  case_ref         text,                       -- waybill / LR / FIR number
  clip_ids         uuid[] not null default '{}',
  event_ids        uuid[] not null default '{}',
  manifest         jsonb not null default '{}'::jsonb,
  manifest_sha256  text check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  signature        text,                       -- base64 Ed25519 over manifest_sha256
  signing_key_id   text,
  pdf_storage_key  text check (pdf_storage_key is null or starts_with(pdf_storage_key, tenant_id::text || '/')),
  status           text not null default 'building' check (status in ('building','sealed','failed')),
  legal_hold       boolean not null default false,
  created_by       uuid references public.profiles(id) on delete set null,
  sealed_at        timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  constraint evidence_sealed_complete check (status <> 'sealed' or (manifest_sha256 is not null and signature is not null and sealed_at is not null))
);
create index evidence_packs_tenant_idx on public.evidence_packs (tenant_id, created_at desc);

create or replace function wm.protect_sealed_evidence() returns trigger
language plpgsql as $$
begin
  if old.status = 'sealed' and (new.manifest, new.manifest_sha256, new.signature, new.clip_ids, new.event_ids, new.status)
                                is distinct from (old.manifest, old.manifest_sha256, old.signature, old.clip_ids, old.event_ids, old.status) then
    raise exception 'sealed evidence packs are immutable (P08)' using errcode = 'integrity_constraint_violation';
  end if;
  return new;
end $$;
create trigger trg_evidence_packs_protect before update on public.evidence_packs for each row execute function wm.protect_sealed_evidence();

-- ---------------------------------------------------------------------------
-- Alerts (contracts: alert.raise / delivery / ack)
-- ---------------------------------------------------------------------------
create table public.alerts (
  id                    uuid primary key default wm.uuid_v7(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  site_id               uuid not null,
  camera_id             uuid,
  event_id              uuid,
  event_started_at      timestamptz,
  rule_id               text not null references public.rule_definitions(id),
  severity              public.severity not null,
  status                public.alert_status not null default 'open',
  title                 jsonb not null check (title ? 'en' and title ? 'ta'),
  body                  jsonb not null default '{}'::jsonb,
  snapshot_key          text check (snapshot_key is null or starts_with(snapshot_key, tenant_id::text || '/')),
  clip_id               uuid references public.clips(id) on delete set null,
  dedupe_key            text not null,
  escalation_policy_id  uuid,
  escalation_level      integer not null default 0 check (escalation_level between 0 and 10),
  next_escalation_at    timestamptz,
  unverified            boolean not null default false,   -- A01: sent although verifiers failed
  is_shadow             boolean not null default false,   -- shadow mode: WatchMAN staff only
  suppressed_reason     text check (suppressed_reason in ('maintenance','mute','quiet_hours','cooldown','storm','shadow','tenant_paused')),
  parent_alert_id       uuid references public.alerts(id) on delete set null,  -- A05 storm collapse
  collapsed_count       integer not null default 0 check (collapsed_count >= 0),
  acknowledged_at       timestamptz,
  acknowledged_by       uuid references public.profiles(id) on delete set null,
  resolved_at           timestamptz,
  resolved_by           uuid references public.profiles(id) on delete set null,
  resolution_note       text,
  legal_hold            boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  foreign key (event_id, event_started_at) references public.events (id, started_at) on delete cascade,
  foreign key (tenant_id, escalation_policy_id) references public.escalation_policies (tenant_id, id) on delete set null (escalation_policy_id),
  constraint alerts_event_pair check ((event_id is null) = (event_started_at is null))
);
create unique index alerts_dedupe_uniq on public.alerts (tenant_id, dedupe_key);
create index alerts_tenant_time on public.alerts (tenant_id, created_at desc);
create index alerts_site_time on public.alerts (site_id, created_at desc);
create index alerts_open_idx on public.alerts (tenant_id, severity, created_at desc) where status in ('open','escalated');
create index alerts_escalation_due on public.alerts (next_escalation_at) where status in ('open','escalated') and next_escalation_at is not null;
create index alerts_event_idx on public.alerts (event_id) where event_id is not null;
create index alerts_created_brin on public.alerts using brin (created_at);

create table public.alert_recipients (
  id                uuid primary key default gen_random_uuid(),
  alert_id          uuid not null references public.alerts(id) on delete cascade,
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  user_id           uuid references public.profiles(id) on delete set null,
  phone_e164        text check (wm.is_e164(phone_e164)),
  channel           public.alert_channel not null,
  locale            public.locale not null default 'ta',
  escalation_level  integer not null default 0 check (escalation_level between 0 and 10),
  is_watchman_support boolean not null default false,
  created_at        timestamptz not null default now(),
  unique (alert_id, user_id, channel, escalation_level)
);
create index alert_recipients_user_idx on public.alert_recipients (user_id, created_at desc);

create table public.alert_deliveries (
  id                  bigint generated always as identity primary key,
  alert_id            uuid not null references public.alerts(id) on delete cascade,
  tenant_id           uuid not null references public.tenants(id) on delete cascade,
  recipient_user_id   uuid references public.profiles(id) on delete set null,
  channel             public.alert_channel not null,
  provider            text,
  provider_message_id text,
  status              public.delivery_status not null,
  error               text,
  attempt             integer not null default 1 check (attempt between 1 and 100),
  at                  timestamptz not null,
  created_at          timestamptz not null default now()
);
-- idempotent persistence of delivery receipts (NATS redelivery / provider webhook retries)
create unique index alert_deliveries_idem on public.alert_deliveries
  (alert_id, coalesce(recipient_user_id, '00000000-0000-0000-0000-000000000000'::uuid), channel, status, attempt);
create index alert_deliveries_alert_idx on public.alert_deliveries (alert_id);
create index alert_deliveries_provider_idx on public.alert_deliveries (provider, provider_message_id) where provider_message_id is not null;

create table public.alert_acks (
  id         uuid primary key default gen_random_uuid(),
  alert_id   uuid not null references public.alerts(id) on delete cascade,
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  user_id    uuid references public.profiles(id) on delete set null,
  action     public.ack_action not null,
  via        public.ack_via not null,
  note       text check (note is null or length(note) <= 2000),
  at         timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (alert_id, user_id, action, at)
);
create index alert_acks_alert_idx on public.alert_acks (alert_id);

-- ack -> alert status + event feedback (feeds the false-alert training set)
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
               when 'escalate' then 'escalated'::public.alert_status end,
    acknowledged_at = coalesce(acknowledged_at, case when new.action <> 'escalate' then new.at end),
    acknowledged_by = coalesce(acknowledged_by, case when new.action <> 'escalate' then new.user_id end),
    next_escalation_at = case when new.action = 'escalate' then now() when new.action <> 'escalate' then null else next_escalation_at end
  where id = new.alert_id;
  if a.event_id is not null and new.action in ('ack','false_alarm','real_incident') then
    update public.events set feedback = case new.action when 'ack' then 'ok' else new.action::text end
     where id = a.event_id and started_at = a.event_started_at;
  end if;
  return new;
end $$;
create trigger trg_alert_acks_apply after insert on public.alert_acks for each row execute function wm.apply_alert_ack();

-- ---------------------------------------------------------------------------
-- In-app notifications inbox (web/mobile bell)
-- ---------------------------------------------------------------------------
create table public.notifications_inbox (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid references public.tenants(id) on delete cascade,
  user_id     uuid not null references public.profiles(id) on delete cascade,
  kind        text not null check (kind in ('alert','system','billing','report','security','support','data_request')),
  title       jsonb not null,
  body        jsonb not null default '{}'::jsonb,
  link        text,
  alert_id    uuid references public.alerts(id) on delete cascade,
  read_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index notifications_inbox_user_unread on public.notifications_inbox (user_id, created_at desc) where read_at is null;

select wm.add_updated_at_trigger(t) from unnest(array['public.clips','public.evidence_packs','public.alerts']::regclass[]) t;
