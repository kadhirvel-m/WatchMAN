-- =============================================================================
-- WatchMAN 0010 — DPDP: data requests (P09), legal holds, retention policies,
-- storage purge queue, wm.apply_retention(), wm.execute_erasure()
-- =============================================================================

create table public.legal_holds (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  scope         text not null check (scope in ('tenant','site','camera','staff','records')),
  site_id       uuid,
  camera_id     uuid,
  staff_id      uuid,
  record_ids    uuid[] not null default '{}',      -- explicit event / clip / alert ids for scope=records
  from_ts       timestamptz,
  to_ts         timestamptz,
  reason        text not null check (length(btrim(reason)) >= 3),
  case_ref      text,
  created_by    uuid references public.profiles(id) on delete set null,
  released_at   timestamptz,
  released_by   uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete cascade,
  constraint legal_holds_window check (to_ts is null or from_ts is null or to_ts > from_ts),
  constraint legal_holds_shape check (
    (scope = 'tenant') or (scope = 'site' and site_id is not null) or (scope = 'camera' and camera_id is not null)
    or (scope = 'staff' and staff_id is not null) or (scope = 'records' and cardinality(record_ids) > 0))
);
create index legal_holds_active on public.legal_holds (tenant_id) where released_at is null;

-- true when (tenant, site, camera, ts[, record id]) is covered by an active hold
create or replace function wm.is_held(p_tenant_id uuid, p_site_id uuid, p_camera_id uuid, p_ts timestamptz, p_record_id uuid default null)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.legal_holds h
     where h.tenant_id = p_tenant_id and h.released_at is null
       and (h.from_ts is null or p_ts >= h.from_ts)
       and (h.to_ts is null or p_ts < h.to_ts)
       and case h.scope
             when 'tenant' then true
             when 'site' then h.site_id = p_site_id
             when 'camera' then h.camera_id = p_camera_id
             when 'records' then p_record_id = any (h.record_ids)
             else false end)
$$;

create table public.retention_policies (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid references public.tenants(id) on delete cascade,   -- null = platform default
  data_class      text not null check (data_class in (
                    'events','clips','alerts','chat_messages','conversations','attendance','camera_status_changes',
                    'ai_usage','erp_records','vehicles_seen','notifications','integration_runs','reports',
                    'former_staff','audit_logs','config_versions')),
  retention_days  integer not null check (retention_days between 1 and 3650),
  action          text not null default 'delete' check (action in ('delete','anonymise')),
  enabled         boolean not null default true,
  updated_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create unique index retention_policies_scope_uniq on public.retention_policies (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), data_class);

-- Storage objects are deleted by the gateway purge worker through the Storage
-- API (deleting storage.objects rows in SQL would orphan the S3 blobs).
create table public.storage_purge_queue (
  id            bigint generated always as identity primary key,
  tenant_id     uuid,
  bucket        text not null,
  object_key    text not null,
  reason        text not null check (reason in ('retention','erasure','consent_withdrawn','manual','tenant_deleted')),
  enqueued_at   timestamptz not null default now(),
  attempts      integer not null default 0,
  last_error    text,
  done_at       timestamptz,
  unique (bucket, object_key)
);
create index storage_purge_queue_pending on public.storage_purge_queue (enqueued_at) where done_at is null;

create table public.retention_runs (
  id           bigint generated always as identity primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  summary      jsonb not null default '[]'::jsonb,
  error        text
);

-- Effective retention in days for a tenant/data class:
-- tenant policy > (events/clips/alerts/vehicles_seen: live subscription tier) > platform default > fallback
create or replace function wm.retention_days(p_tenant_id uuid, p_class text) returns integer
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select r.retention_days from public.retention_policies r where r.tenant_id = p_tenant_id and r.data_class = p_class and r.enabled),
    case when p_class in ('events','clips','alerts','vehicles_seen') then
      (select max(s.retention_days) from public.subscriptions s
        where s.tenant_id = p_tenant_id and s.status in ('trialing','active','past_due','grace','read_only','paused')) end,
    (select r.retention_days from public.retention_policies r where r.tenant_id is null and r.data_class = p_class and r.enabled),
    case p_class when 'audit_logs' then 1095 when 'ai_usage' then 400 when 'camera_status_changes' then 400
                 when 'erp_records' then 365 when 'attendance' then 365 when 'former_staff' then 365
                 when 'chat_messages' then 90 when 'conversations' then 90 when 'notifications' then 90
                 when 'integration_runs' then 180 when 'reports' then 365 when 'config_versions' then 365
                 else 30 end)
$$;

-- ---------------------------------------------------------------------------
-- wm.apply_retention(): deletes / anonymises data past retention, per tenant.
-- Respects row-level legal_hold flags, active legal_holds and sealed evidence
-- packs. Works in batches; safe to run repeatedly (idempotent). Intended to run
-- daily (pg_cron or the gateway scheduler) as service_role / postgres.
-- ---------------------------------------------------------------------------
create or replace function wm.apply_retention(p_now timestamptz default now(), p_batch integer default 5000)
returns table (tenant_id uuid, data_class text, affected bigint)
language plpgsql volatile security definer set search_path = '' as $$
declare
  t record; v_cut timestamptz; v_n bigint; v_run bigint; v_summary jsonb := '[]'::jsonb;
begin
  if (select auth.uid()) is not null and not wm.has_global('retention:manage') then
    raise exception 'permission denied: retention:manage' using errcode = 'insufficient_privilege';
  end if;
  insert into public.retention_runs default values returning id into v_run;

  for t in select id from public.tenants loop
    ---- clips: enqueue storage purge, mark purged
    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'clips'));
    with victims as (
      select c.id, c.storage_key from public.clips c
       where c.tenant_id = t.id and c.created_at < v_cut and c.purged_at is null and not c.legal_hold
         and not wm.is_held(c.tenant_id, c.site_id, c.camera_id, c.from_ts, c.id)
         and not exists (select 1 from public.evidence_packs ep where ep.tenant_id = c.tenant_id and ep.status = 'sealed' and c.id = any (ep.clip_ids))
       limit p_batch),
    q as (
      insert into public.storage_purge_queue (tenant_id, bucket, object_key, reason)
      select t.id, 'clips', v.storage_key, 'retention' from victims v where v.storage_key is not null
      on conflict (bucket, object_key) do nothing)
    update public.clips c set status = 'purged', purged_at = p_now from victims v where c.id = v.id;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'clips'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    ---- events (cascades to alerts, embeddings; snapshots queued for purge)
    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'events'));
    with victims as (
      select e.id, e.started_at, e.snapshot_key from public.events e
       where e.tenant_id = t.id and e.started_at < v_cut and not e.legal_hold
         and not wm.is_held(e.tenant_id, e.site_id, e.camera_id, e.started_at, e.id)
         and not exists (select 1 from public.alerts a where a.event_id = e.id and a.event_started_at = e.started_at and a.legal_hold)
         and not exists (select 1 from public.evidence_packs ep where ep.tenant_id = e.tenant_id and ep.status = 'sealed' and e.id = any (ep.event_ids))
       limit p_batch),
    q as (
      insert into public.storage_purge_queue (tenant_id, bucket, object_key, reason)
      select t.id, 'snapshots', v.snapshot_key, 'retention' from victims v where v.snapshot_key is not null
      on conflict (bucket, object_key) do nothing)
    delete from public.events e using victims v where e.id = v.id and e.started_at = v.started_at;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'events'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    ---- event-less alerts (platform health) past retention
    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'alerts'));
    delete from public.alerts a
     where a.id in (select a2.id from public.alerts a2
                     where a2.tenant_id = t.id and a2.event_id is null and a2.created_at < v_cut and not a2.legal_hold
                       and not wm.is_held(a2.tenant_id, a2.site_id, a2.camera_id, a2.created_at, a2.id)
                     limit p_batch);
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'alerts'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    ---- ANPR ledger
    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'vehicles_seen'));
    delete from public.vehicles_seen v where v.id in (
      select v2.id from public.vehicles_seen v2
       where v2.tenant_id = t.id and coalesce(v2.exit_at, v2.entry_at) < v_cut
         and not wm.is_held(v2.tenant_id, v2.site_id, coalesce(v2.entry_camera_id, v2.exit_camera_id), coalesce(v2.entry_at, v2.exit_at), v2.id)
       limit p_batch);
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'vehicles_seen'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    ---- chat messages: anonymise content (keeps conversation metrics)
    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'chat_messages'));
    update public.chat_messages m set content = null, parts = '[]'::jsonb, tool_calls = null, redacted_at = p_now
     where m.tenant_id = t.id and m.created_at < v_cut and m.redacted_at is null;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'chat_messages'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'conversations'));
    update public.conversations c set phone_e164 = null, summary = null
     where c.tenant_id = t.id and c.last_message_at < v_cut and (c.phone_e164 is not null or c.summary is not null);
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'conversations'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    ---- simple time-based deletes
    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'attendance'));
    delete from public.attendance a where a.tenant_id = t.id and a.work_date < v_cut::date
      and not wm.is_held(a.tenant_id, a.site_id, null, a.work_date::timestamptz, a.id);
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'attendance'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'camera_status_changes'));
    delete from public.camera_status_changes c where c.tenant_id = t.id and c.changed_at < v_cut;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'camera_status_changes'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'erp_records'));
    delete from public.erp_records r where r.tenant_id = t.id and r.occurred_at < v_cut
      and not wm.is_held(r.tenant_id, r.site_id, null, r.occurred_at, r.id);
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'erp_records'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'ai_usage'));
    delete from public.ai_usage u where u.tenant_id = t.id and u.at < v_cut;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'ai_usage'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'notifications'));
    delete from public.notifications_inbox n where n.tenant_id = t.id and n.created_at < v_cut;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'notifications'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'integration_runs'));
    delete from public.integration_runs r where r.tenant_id = t.id and r.created_at < v_cut;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'integration_runs'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'config_versions'));
    delete from public.config_versions c where c.tenant_id = t.id and c.created_at < v_cut;
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'config_versions'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

    ---- former staff: anonymise after retention following left_on
    v_cut := p_now - make_interval(days => wm.retention_days(t.id, 'former_staff'));
    update public.staff s set full_name = 'Former staff ' || left(s.id::text, 8), phone_e164 = null, employee_code = null,
           erp_salesperson_ref = null, anonymised_at = p_now
     where s.tenant_id = t.id and s.left_on is not null and s.left_on < v_cut::date and s.anonymised_at is null
       and not exists (select 1 from public.legal_holds h where h.tenant_id = s.tenant_id and h.staff_id = s.id and h.released_at is null);
    get diagnostics v_n = row_count;
    if v_n > 0 then tenant_id := t.id; data_class := 'former_staff'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;
  end loop;

  ---- consents past expiry -> expired (trigger deletes face templates, P10)
  update public.staff_consents c set status = 'expired', withdrawn_at = p_now, withdrawal_reason = 'expired'
   where c.status = 'granted' and c.expires_at is not null and c.expires_at <= p_now;
  get diagnostics v_n = row_count;
  if v_n > 0 then tenant_id := null; data_class := 'expired_consents'; affected := v_n;
      v_summary := v_summary || jsonb_build_array(jsonb_build_object('tenant_id', tenant_id, 'class', data_class, 'n', affected)); return next; end if;

  ---- platform-wide housekeeping
  delete from public.idempotency_keys k where k.expires_at < p_now;
  delete from public.token_revocations r where r.expires_at < p_now;
  delete from public.storage_purge_queue s where s.done_at is not null and s.done_at < p_now - interval '30 days';

  update public.retention_runs set finished_at = clock_timestamp(),
         summary = v_summary
   where id = v_run;
  insert into public.audit_logs (actor_type, action, resource_type, resource_id, details)
  values ('system', 'retention.applied', 'retention_runs', v_run::text, jsonb_build_object('at', p_now, 'classes', jsonb_array_length(v_summary)));
  return;
end $$;

-- ---------------------------------------------------------------------------
-- Data principal requests (DPDP; P09)
-- ---------------------------------------------------------------------------
create table public.data_requests (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid not null references public.tenants(id) on delete cascade,
  request_type         public.data_request_type not null,
  status               public.data_request_status not null default 'received',
  subject_type         text not null check (subject_type in ('staff','user','visitor','contact')),
  subject_staff_id     uuid,
  subject_profile_id   uuid references public.profiles(id) on delete set null,
  subject_phone_e164   text check (wm.is_e164(subject_phone_e164)),
  subject_name         text,
  description          text,
  received_via         text not null default 'web' check (received_via in ('web','mobile','whatsapp','email','paper','phone')),
  requested_by         uuid references public.profiles(id) on delete set null,
  verified_at          timestamptz,
  verified_by          uuid references public.profiles(id) on delete set null,
  verification_method  text,
  due_at               timestamptz not null default now() + interval '30 days',
  completed_at         timestamptz,
  rejection_reason     text,
  result               jsonb not null default '{}'::jsonb,
  certificate          jsonb,
  certificate_sha256   text check (certificate_sha256 ~ '^[0-9a-f]{64}$'),
  export_storage_key   text check (export_storage_key is null or starts_with(export_storage_key, tenant_id::text || '/')),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  foreign key (tenant_id, subject_staff_id) references public.staff (tenant_id, id) on delete set null (subject_staff_id),
  constraint data_requests_subject_shape check (
    (subject_type = 'staff' and subject_staff_id is not null) or
    (subject_type = 'user' and subject_profile_id is not null) or
    (subject_type in ('visitor','contact'))),
  constraint data_requests_completion check (status not in ('completed','rejected') or completed_at is not null),
  constraint data_requests_verified_before_work check (status not in ('in_progress','completed') or verified_at is not null)
);
create index data_requests_tenant_idx on public.data_requests (tenant_id, created_at desc);
create index data_requests_due_idx on public.data_requests (due_at) where status not in ('completed','rejected','cancelled');

-- Execute an erasure request: anonymise/delete subject data across tables,
-- queue storage purges, honour legal holds, issue a hashed certificate.
create or replace function wm.execute_erasure(p_request_id uuid)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.data_requests; v_counts jsonb := '{}'::jsonb; v_n bigint; v_phone text; v_cert jsonb;
begin
  select * into r from public.data_requests where id = p_request_id for update;
  if not found then raise exception 'data request not found' using errcode = 'no_data_found'; end if;
  if (select auth.uid()) is not null and not wm.has_permission('data_request:process', r.tenant_id) then
    raise exception 'permission denied: data_request:process' using errcode = 'insufficient_privilege';
  end if;
  if r.request_type <> 'erasure' then raise exception 'request is not an erasure request' using errcode = 'check_violation'; end if;
  if r.verified_at is null then raise exception 'request must be verified before execution' using errcode = 'check_violation'; end if;
  if r.status in ('completed','rejected','cancelled') then return r.certificate; end if;

  -- legal hold exception
  if r.subject_type = 'staff' and exists (select 1 from public.legal_holds h where h.tenant_id = r.tenant_id and h.released_at is null
                                            and (h.scope = 'tenant' or h.staff_id = r.subject_staff_id)) then
    update public.data_requests set status = 'on_hold_legal', result = jsonb_build_object('reason', 'active legal hold') where id = r.id;
    return null;
  end if;

  if r.subject_type = 'staff' then
    select phone_e164 into v_phone from public.staff where id = r.subject_staff_id;
    delete from public.staff_face_templates where tenant_id = r.tenant_id and staff_id = r.subject_staff_id;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('face_templates_deleted', v_n);
    insert into public.storage_purge_queue (tenant_id, bucket, object_key, reason)
      select r.tenant_id, 'evidence', c.evidence_key, 'erasure' from public.staff_consents c
       where c.staff_id = r.subject_staff_id and c.evidence_key is not null
      on conflict (bucket, object_key) do nothing;
    update public.staff_consents set evidence_key = null,
           status = case when status = 'granted' then 'withdrawn'::public.consent_status else status end,
           withdrawn_at = coalesce(withdrawn_at, now()), withdrawal_reason = coalesce(withdrawal_reason, 'erasure request')
     where staff_id = r.subject_staff_id;
    delete from public.attendance where tenant_id = r.tenant_id and staff_id = r.subject_staff_id;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('attendance_deleted', v_n);
    update public.staff set full_name = 'Erased staff ' || left(id::text, 8), phone_e164 = null, employee_code = null,
           erp_salesperson_ref = null, designation = null, profile_id = null, active = false, attendance_mode = 'manual',
           anonymised_at = now()
     where id = r.subject_staff_id;
    v_counts := v_counts || jsonb_build_object('staff_anonymised', 1);
  elsif r.subject_type = 'user' then
    select phone_e164 into v_phone from public.profiles where id = r.subject_profile_id;
    update public.memberships set revoked_at = now() where user_id = r.subject_profile_id and tenant_id = r.tenant_id and revoked_at is null;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('memberships_revoked', v_n);
  else
    v_phone := r.subject_phone_e164;
  end if;

  if v_phone is not null then
    update public.chat_messages m set content = null, parts = '[]'::jsonb, tool_calls = null, redacted_at = now()
      from public.conversations c
     where c.id = m.conversation_id and c.tenant_id = r.tenant_id and m.tenant_id = r.tenant_id and c.phone_e164 = v_phone and m.redacted_at is null;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('chat_messages_redacted', v_n);
    update public.conversations set phone_e164 = null, summary = null where tenant_id = r.tenant_id and phone_e164 = v_phone;
    update public.alert_recipients set phone_e164 = null where tenant_id = r.tenant_id and phone_e164 = v_phone;
    get diagnostics v_n = row_count; v_counts := v_counts || jsonb_build_object('alert_recipients_redacted', v_n);
  end if;

  v_cert := jsonb_build_object(
    'request_id', r.id, 'tenant_id', r.tenant_id, 'subject_type', r.subject_type,
    'executed_at', now(), 'actions', v_counts,
    'note', 'Video evidence of the subject is retained only until the tenant retention period expires unless under legal hold; it is not indexed by identity.');
  update public.data_requests set status = 'completed', completed_at = now(), result = v_counts, certificate = v_cert,
         certificate_sha256 = encode(extensions.digest(v_cert::text, 'sha256'), 'hex')
   where id = r.id;
  insert into public.audit_logs (tenant_id, actor_id, actor_type, action, resource_type, resource_id, details)
  values (r.tenant_id, (select auth.uid()), case when (select auth.uid()) is null then 'service' else 'user' end,
          'data_request.erasure_executed', 'data_requests', r.id::text, v_counts);
  return v_cert;
end $$;

select wm.add_updated_at_trigger(t) from unnest(array['public.legal_holds','public.retention_policies','public.data_requests']::regclass[]) t;

revoke all on function wm.apply_retention(timestamptz, integer), wm.execute_erasure(uuid) from public;
grant execute on function wm.apply_retention(timestamptz, integer) to service_role;
grant execute on function wm.execute_erasure(uuid) to authenticated, service_role;
