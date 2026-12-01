-- =============================================================================
-- WatchMAN 0007 — staff, consent, encrypted face templates, attendance,
-- ERP integrations, normalised ERP records, ANPR vehicles seen
-- =============================================================================

create table public.staff (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid,
  profile_id      uuid references public.profiles(id) on delete set null,   -- if the staff member also logs in
  employee_code   text check (employee_code is null or length(employee_code) <= 64),
  full_name       text not null check (length(btrim(full_name)) between 1 and 200),
  phone_e164      text check (wm.is_e164(phone_e164)),
  designation     text,
  erp_salesperson_ref text,                   -- join key to ERP bills (conversion per staff)
  attendance_mode text not null default 'manual' check (attendance_mode in ('face','manual','pin')),
  active          boolean not null default true,
  joined_on       date,
  left_on         date,
  anonymised_at   timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  deleted_at      timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete set null (site_id)
);
create unique index staff_code_uniq on public.staff (tenant_id, employee_code) where employee_code is not null and deleted_at is null;
create index staff_site_idx on public.staff (site_id) where deleted_at is null;

-- Explicit written consent for face attendance (DPDP; founder decision)
create table public.staff_consents (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  staff_id          uuid not null,
  purpose           text not null default 'face_attendance' check (purpose in ('face_attendance','monitoring_notice','whatsapp_contact')),
  status            public.consent_status not null default 'granted',
  notice_version    text not null,
  notice_locale     public.locale not null default 'ta',
  method            text not null check (method in ('signed_paper','e_sign','in_app','whatsapp')),
  evidence_key      text check (evidence_key is null or starts_with(evidence_key, tenant_id::text || '/')),
  granted_at        timestamptz not null default now(),
  withdrawn_at      timestamptz,
  withdrawal_reason text,
  recorded_by       uuid references public.profiles(id) on delete set null,
  expires_at        timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade,
  constraint staff_consents_withdrawn_shape check ((status = 'granted') = (withdrawn_at is null))
);
create unique index staff_consents_active_uniq on public.staff_consents (staff_id, purpose) where status = 'granted';
create index staff_consents_tenant_idx on public.staff_consents (tenant_id);

-- Face templates: ciphertext only (AES-256-GCM, encrypted by vision-worker with a
-- KMS/k8s-secret key identified by key_id). Plaintext embeddings never touch SQL.
-- API roles may see metadata but never the ciphertext column (column grants).
create table public.staff_face_templates (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  staff_id           uuid not null,
  consent_id         uuid not null references public.staff_consents(id) on delete cascade,
  model              text not null default 'opencv_sface_2021dec',
  template_ciphertext bytea not null check (octet_length(template_ciphertext) between 32 and 65536),
  nonce              bytea check (nonce is null or octet_length(nonce) = 12),
  key_id             text not null,
  algo               text not null default 'aes-256-gcm' check (algo in ('aes-256-gcm','xchacha20-poly1305')),
  quality_score      real check (quality_score between 0 and 1),
  enrolled_by        uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade
);
create index staff_face_templates_staff_idx on public.staff_face_templates (staff_id);
create index staff_face_templates_tenant_idx on public.staff_face_templates (tenant_id);

-- A template can only be stored under an active consent for that staff member.
create or replace function wm.require_face_consent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.staff_consents c
                  where c.id = new.consent_id and c.staff_id = new.staff_id and c.tenant_id = new.tenant_id
                    and c.purpose = 'face_attendance' and c.status = 'granted'
                    and (c.expires_at is null or c.expires_at > now())) then
    raise exception 'no active face_attendance consent for staff %', new.staff_id using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trg_face_templates_consent before insert or update on public.staff_face_templates
  for each row execute function wm.require_face_consent();

-- P10: withdrawing consent deletes face templates immediately (well within the
-- 24 h requirement) and falls the staff member back to manual attendance.
create or replace function wm.on_consent_withdrawn() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_deleted int;
begin
  if new.status in ('withdrawn','expired') and old.status = 'granted' and new.purpose = 'face_attendance' then
    delete from public.staff_face_templates where staff_id = new.staff_id and tenant_id = new.tenant_id;
    get diagnostics v_deleted = row_count;
    update public.staff set attendance_mode = 'manual' where id = new.staff_id and attendance_mode = 'face';
    insert into public.audit_logs (tenant_id, actor_id, actor_type, action, resource_type, resource_id, details)
    values (new.tenant_id, (select auth.uid()), case when (select auth.uid()) is null then 'service' else 'user' end,
            'staff_consent.withdrawn', 'staff', new.staff_id::text,
            jsonb_build_object('consent_id', new.id, 'templates_deleted', v_deleted));
  end if;
  return new;
end $$;
-- trigger attached in 0009 (needs audit_logs)

create table public.attendance (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid not null,
  staff_id      uuid not null,
  work_date     date not null,
  first_in_at   timestamptz,
  last_out_at   timestamptz,
  source        text not null check (source in ('face','manual','pin','erp')),
  camera_id     uuid,
  confidence    real check (confidence between 0 and 1),
  marked_by     uuid references public.profiles(id) on delete set null,
  note          text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete set null (camera_id),
  unique (staff_id, work_date, site_id),
  constraint attendance_order check (last_out_at is null or first_in_at is null or last_out_at >= first_in_at)
);
create index attendance_site_date on public.attendance (site_id, work_date desc);

-- ---------------------------------------------------------------------------
-- Integrations (ERP / e-way bill / Vahan / CSV). Secrets by reference only.
-- ---------------------------------------------------------------------------
create table public.integrations (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid,
  kind               public.integration_kind not null,
  name               text not null,
  provider           text,                  -- e.g. 'gsp:xyz', 'tally', 'custom'
  config             jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  credential_secret_id uuid,
  schedule_cron      text check (schedule_cron is null or schedule_cron ~ '^(\S+\s+){4}\S+$'),
  field_mapping      jsonb not null default '{}'::jsonb,
  status             text not null default 'active' check (status in ('active','paused','error','disabled')),
  last_success_at    timestamptz,
  last_error         text,
  created_by         uuid references public.profiles(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  deleted_at         timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  constraint integrations_config_no_secrets check (not (config ?| array['password','secret','api_key','token','client_secret']))
);
create index integrations_tenant_idx on public.integrations (tenant_id) where deleted_at is null;

create table public.integration_runs (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  integration_id   uuid not null,
  status           public.run_status not null default 'queued',
  trigger          text not null default 'schedule' check (trigger in ('schedule','manual','webhook','upload')),
  source_file_key  text check (source_file_key is null or starts_with(source_file_key, tenant_id::text || '/')),
  rows_read        integer not null default 0 check (rows_read >= 0),
  rows_upserted    integer not null default 0 check (rows_upserted >= 0),
  rows_rejected    integer not null default 0 check (rows_rejected >= 0),
  errors           jsonb not null default '[]'::jsonb,
  started_at       timestamptz,
  finished_at      timestamptz,
  created_at       timestamptz not null default now(),
  foreign key (tenant_id, integration_id) references public.integrations (tenant_id, id) on delete cascade
);
create index integration_runs_integration_idx on public.integration_runs (integration_id, created_at desc);

-- Normalised ERP records: jewellery bills, logistics trips / LR / waybills, e-way bills
create table public.erp_records (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid,
  integration_id   uuid,
  record_type      text not null check (record_type in ('bill','trip','lr','waybill','eway_bill','scan','dock_schedule')),
  external_id      text not null,
  occurred_at      timestamptz not null,
  counter_ref      text,
  salesperson_ref  text,
  amount_paise     bigint check (amount_paise >= 0),
  vehicle_number   text check (vehicle_number is null or vehicle_number ~ '^[A-Z0-9]{4,12}$'),
  document_number  text,
  scheduled_at     timestamptz,
  location_ref     text,
  data             jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, integration_id) references public.integrations (tenant_id, id) on delete set null (integration_id),
  unique (tenant_id, record_type, external_id)
);
create index erp_records_site_time on public.erp_records (site_id, occurred_at desc);
create index erp_records_vehicle on public.erp_records (tenant_id, vehicle_number, occurred_at desc) where vehicle_number is not null;
create index erp_records_document on public.erp_records (tenant_id, document_number) where document_number is not null;
create index erp_records_data_gin on public.erp_records using gin (data jsonb_path_ops);
create index erp_records_time_brin on public.erp_records using brin (occurred_at);

-- ANPR gate ledger: entry/exit pairing and detention
create table public.vehicles_seen (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  site_id            uuid not null,
  plate              text not null check (plate ~ '^[A-Z0-9]{4,12}$'),
  plate_confidence   real check (plate_confidence between 0 and 1),
  entry_camera_id    uuid,
  exit_camera_id     uuid,
  entry_at           timestamptz,
  exit_at            timestamptz,
  entry_event_id     uuid,
  exit_event_id      uuid,
  entry_snapshot_key text,
  exit_snapshot_key  text,
  dwell_seconds      integer generated always as (case when entry_at is not null and exit_at is not null then extract(epoch from (exit_at - entry_at))::int end) stored,
  expected           boolean,                -- matched against ERP / e-way bill
  erp_record_id      uuid references public.erp_records(id) on delete set null,
  vahan_status       jsonb,
  vehicle_color      text,
  vehicle_class      text,
  status             text not null default 'on_site' check (status in ('on_site','exited','unpaired','exit_only')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, entry_camera_id) references public.cameras (tenant_id, id) on delete set null (entry_camera_id),
  foreign key (tenant_id, exit_camera_id) references public.cameras (tenant_id, id) on delete set null (exit_camera_id),
  constraint vehicles_seen_has_time check (entry_at is not null or exit_at is not null),
  constraint vehicles_seen_order check (exit_at is null or entry_at is null or exit_at >= entry_at)
);
create index vehicles_seen_plate on public.vehicles_seen (tenant_id, plate, coalesce(entry_at, exit_at) desc);
create index vehicles_seen_on_site on public.vehicles_seen (site_id, entry_at) where status = 'on_site';
create index vehicles_seen_time_brin on public.vehicles_seen using brin (created_at);

select wm.add_updated_at_trigger(t) from unnest(array[
  'public.staff','public.staff_consents','public.attendance','public.integrations','public.erp_records','public.vehicles_seen'
]::regclass[]) t;
