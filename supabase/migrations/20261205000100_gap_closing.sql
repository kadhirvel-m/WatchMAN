-- =============================================================================
-- Contract v1.2.1 gap closing (contracts/README.md §6).
--
--   1. BL-13 deterrence: stream-gateway output driver results on
--      deterrence_triggers (exec_status / executed_at / exec_result), optional
--      camera-hosted speaker (deterrence_outputs.camera_id) and driver hints.
--   2. Face enrolment (vision-worker consumer of wm.cmd.face.enrol): job
--      lifecycle, service-role RPCs that re-check consent atomically, and a
--      P10 sweep for consents that lapse by time (expires_at) or staff removal.
--   3. Health rule catalogue: recorder health (HDD, recording off, gaps,
--      clock drift, unreachable), recorder_offline_armed, image_quality and the
--      emergency drill rule, so their events / alerts are never dead-lettered.
--   4. BL-11 custom prompt rules: tenant-owned rule_definitions rows
--      (custom_tenant_id) created by a trigger when a custom.* rule_configs row
--      is written; catalogue reads stay tenant-isolated.
--   5. §6 mismatches: camera_quality is hourly history (latest view added),
--      shipment proof WhatsApp send status, drill bookkeeping, payment links.
-- =============================================================================

-- 1. deterrence ------------------------------------------------------------------
alter table public.deterrence_outputs add column if not exists camera_id uuid;
alter table public.deterrence_outputs add column if not exists config jsonb not null default '{}'::jsonb
  check (jsonb_typeof(config) = 'object');
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'deterrence_outputs_camera_fk') then
    alter table public.deterrence_outputs add constraint deterrence_outputs_camera_fk
      foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete set null (camera_id);
  end if;
end $$;
create index if not exists deterrence_outputs_camera_idx on public.deterrence_outputs (camera_id) where camera_id is not null;
comment on column public.deterrence_outputs.camera_id is
  'Device that hosts the output when it is not the recorder (IP camera with built-in speaker / alarm out). Credentials come from that camera.';
comment on column public.deterrence_outputs.config is
  'Driver hints for stream-gateway: {"api": "hikvision_isapi|dahua_cgi|onvif", "relay_token": "...", "audio_channel": 1, "audio_codec": "g711ulaw"}';

alter table public.deterrence_triggers add column if not exists exec_status text
  check (exec_status is null or exec_status in ('pending','ok','partial','failed','unsupported'));
alter table public.deterrence_triggers add column if not exists executed_at timestamptz;
alter table public.deterrence_triggers add column if not exists exec_result jsonb not null default '{}'::jsonb
  check (jsonb_typeof(exec_result) = 'object');
alter table public.deterrence_triggers add column if not exists exec_error text
  check (exec_error is null or length(exec_error) <= 500);
comment on column public.deterrence_triggers.source is
  'DB vocabulary manual|auto|assistant|drill. cmd.deterrence.source web|chat|auto maps web->manual, chat->assistant.';
comment on column public.deterrence_triggers.exec_status is
  'Output driver result (wm.event.deterrence.<tenant> from stream-gateway): pending until the result arrives.';

-- 2. face enrolment ----------------------------------------------------------------
alter table public.face_enrolment_jobs drop constraint if exists face_enrolment_jobs_status_check;
alter table public.face_enrolment_jobs add constraint face_enrolment_jobs_status_check
  check (status in ('queued','processing','enrolled','failed'));
alter table public.face_enrolment_jobs add column if not exists started_at   timestamptz;
alter table public.face_enrolment_jobs add column if not exists finished_at  timestamptz;
alter table public.face_enrolment_jobs add column if not exists template_ids uuid[] not null default '{}';
alter table public.face_enrolment_jobs add column if not exists attempts     integer not null default 0 check (attempts >= 0);

-- active consent = granted face_attendance consent, not expired, staff active
create or replace function wm.face_consent_active(p_tenant_id uuid, p_staff_id uuid, p_consent_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.staff_consents c
      join public.staff s on s.id = c.staff_id and s.tenant_id = c.tenant_id
     where c.id = p_consent_id and c.tenant_id = p_tenant_id and c.staff_id = p_staff_id
       and c.purpose = 'face_attendance' and c.status = 'granted'
       and (c.expires_at is null or c.expires_at > now())
       and s.active and s.deleted_at is null)
$$;

revoke all on function wm.face_consent_active(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function public.vision_face_consent_active(p_tenant_id uuid, p_staff_id uuid, p_consent_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select wm.face_consent_active(p_tenant_id, p_staff_id, p_consent_id)
$$;
comment on function public.vision_face_consent_active(uuid, uuid, uuid) is
  'vision-worker (service_role): is this face_attendance consent active for the staff member right now?';
revoke all on function public.vision_face_consent_active(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.vision_face_consent_active(uuid, uuid, uuid) to service_role;

-- Claims a job for processing. Returns null when the job is unknown, of another
-- tenant or already finished (redelivery after success is a no-op).
create or replace function public.vision_start_face_enrolment(p_tenant_id uuid, p_job_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j public.face_enrolment_jobs;
begin
  select * into j from public.face_enrolment_jobs where id = p_job_id and tenant_id = p_tenant_id for update;
  if not found or j.status in ('enrolled','failed') then
    return null;
  end if;
  update public.face_enrolment_jobs set status = 'processing', started_at = coalesce(started_at, now()),
         attempts = attempts + 1, updated_at = now()
   where id = p_job_id returning * into j;
  return jsonb_build_object('job_id', j.id, 'staff_id', j.staff_id, 'consent_id', j.consent_id,
    'photo_keys', to_jsonb(j.photo_keys), 'attempts', j.attempts,
    'consent_active', j.consent_id is not null and wm.face_consent_active(p_tenant_id, j.staff_id, j.consent_id));
end $$;
revoke all on function public.vision_start_face_enrolment(uuid, uuid) from public, anon, authenticated;
grant execute on function public.vision_start_face_enrolment(uuid, uuid) to service_role;

-- Completes a job atomically: consent is re-checked under the job lock, the new
-- templates (application-encrypted ciphertext) replace the staff member's old
-- ones, and the job is closed. p_templates = [{ciphertext_b64, nonce_b64, key_id,
-- algo, model, quality_score}]. A job whose consent is no longer active fails
-- with error 'consent_inactive' and stores nothing.
create or replace function public.vision_complete_face_enrolment(
  p_tenant_id uuid, p_job_id uuid, p_templates jsonb, p_rejected jsonb default '[]'::jsonb, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare j public.face_enrolment_jobs; t jsonb; v_id uuid; v_ids uuid[] := '{}'; v_n int;
begin
  select * into j from public.face_enrolment_jobs where id = p_job_id and tenant_id = p_tenant_id for update;
  if not found then
    raise exception 'face enrolment job % not found', p_job_id using errcode = 'no_data_found';
  end if;
  if j.status in ('enrolled','failed') then
    return jsonb_build_object('status', j.status, 'template_ids', to_jsonb(j.template_ids), 'error', j.error, 'replayed', true);
  end if;
  v_n := coalesce(jsonb_array_length(p_templates), 0);
  if p_error is null and (j.consent_id is null or not wm.face_consent_active(p_tenant_id, j.staff_id, j.consent_id)) then
    p_error := 'consent_inactive';
  end if;
  if p_error is null and v_n = 0 then
    p_error := 'no_usable_face';
  end if;
  if p_error is not null then
    update public.face_enrolment_jobs set status = 'failed', error = left(p_error, 500), accepted = 0,
           rejected = coalesce(p_rejected, '[]'::jsonb), finished_at = now(), updated_at = now()
     where id = p_job_id;
    return jsonb_build_object('status', 'failed', 'template_ids', '[]'::jsonb, 'error', left(p_error, 500), 'replayed', false);
  end if;
  if v_n > 5 then
    raise exception 'at most 5 templates per job' using errcode = 'check_violation';
  end if;
  delete from public.staff_face_templates where tenant_id = p_tenant_id and staff_id = j.staff_id;
  for t in select * from jsonb_array_elements(p_templates) loop
    insert into public.staff_face_templates (tenant_id, staff_id, consent_id, model, template_ciphertext, nonce, key_id, algo, quality_score, enrolled_by)
    values (p_tenant_id, j.staff_id, j.consent_id, coalesce(t->>'model', 'opencv_sface_2021dec'),
            decode(t->>'ciphertext_b64', 'base64'),
            case when t->>'nonce_b64' is null then null else decode(t->>'nonce_b64', 'base64') end,
            t->>'key_id', coalesce(t->>'algo', 'aes-256-gcm'), (t->>'quality_score')::real, j.created_by)
    returning id into v_id;
    v_ids := v_ids || v_id;
  end loop;
  update public.face_enrolment_jobs set status = 'enrolled', error = null, accepted = v_n, template_ids = v_ids,
         rejected = coalesce(p_rejected, '[]'::jsonb), finished_at = now(), updated_at = now()
   where id = p_job_id;
  insert into public.audit_logs (tenant_id, actor_id, actor_type, action, resource_type, resource_id, details)
  values (p_tenant_id, null, 'service', 'staff_face.enrolled', 'staff', j.staff_id::text,
          jsonb_build_object('job_id', p_job_id, 'consent_id', j.consent_id, 'templates', v_n));
  return jsonb_build_object('status', 'enrolled', 'template_ids', to_jsonb(v_ids), 'error', null, 'replayed', false);
end $$;
revoke all on function public.vision_complete_face_enrolment(uuid, uuid, jsonb, jsonb, text) from public, anon, authenticated;
grant execute on function public.vision_complete_face_enrolment(uuid, uuid, jsonb, jsonb, text) to service_role;

-- P10: templates whose consent lapsed without a status change (expires_at in the
-- past) or whose staff member left are deleted; run hourly (well inside 24 h).
create or replace function wm.purge_inactive_face_templates() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  with d as (
    delete from public.staff_face_templates t
     where not wm.face_consent_active(t.tenant_id, t.staff_id, t.consent_id)
    returning t.tenant_id, t.staff_id)
  select count(*) into v_n from d;
  if v_n > 0 then
    insert into public.audit_logs (tenant_id, actor_id, actor_type, action, resource_type, resource_id, details)
    values (null, null, 'service', 'staff_face.purged', 'staff_face_templates', null, jsonb_build_object('templates_deleted', v_n));
  end if;
  return v_n;
end $$;
revoke all on function wm.purge_inactive_face_templates() from public, anon, authenticated;
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('wm-purge-face-templates', '7 * * * *', 'select wm.purge_inactive_face_templates()');
  end if;
end $$;

-- 3. health / drill rule catalogue ---------------------------------------------------
insert into public.rule_definitions (id, pack, vertical, name, description, logic, default_severity, default_thresholds, default_cooldown_s,
  default_schedule_kind, required_camera_kinds, required_zone_kinds, requires_erp, requires_consent, emits_alert, phase, difficulty, verification_default)
select v.id, v.pack, 'platform', v.name::jsonb, v.descr::jsonb, v.logic, v.sev::public.severity, v.th::jsonb, v.cool, 'always', '{}', '{}', false, false, v.emits, 'v1', 'easy',
       '{"mode":"none"}'::jsonb
  from (values
  ('platform.health.hdd_error', 'platform.health', '{"en":"DVR hard disk failure","ta":"DVR ஹார்ட் டிஸ்க் பழுது"}',
   '{"en":"A recorder disk is missing, failed or unformatted, so nothing is being recorded on it.","ta":"பதிவுக் கருவியின் வட்டு இல்லை / பழுது / வடிவமைக்கப்படவில்லை."}',
   'stream-gateway recorder poll (ISAPI/CGI/ONVIF): disk status (BL-02)', 'high', '{}', 21600, true),
  ('platform.health.recording_stopped', 'platform.health', '{"en":"DVR is not recording","ta":"DVR பதிவு செய்யவில்லை"}',
   '{"en":"A camera channel has stopped recording on the DVR.","ta":"ஒரு கேமரா சேனல் DVR-இல் பதிவு செய்வதை நிறுத்தியுள்ளது."}',
   'Recorder recording state / last recording end (BL-02)', 'high', '{}', 3600, true),
  ('platform.health.recording_gap', 'platform.health', '{"en":"Gaps in DVR recording","ta":"DVR பதிவில் இடைவெளிகள்"}',
   '{"en":"24 h recording coverage of a channel is below 90%.","ta":"ஒரு சேனலின் 24 மணி நேர பதிவு 90%-க்கும் குறைவு."}',
   'Recording search coverage < 90 % over 24 h (BL-02)', 'medium', '{"min_coverage_24h":0.9}', 86400, true),
  ('platform.health.clock_drift', 'platform.health', '{"en":"DVR clock is wrong","ta":"DVR நேரம் தவறாக உள்ளது"}',
   '{"en":"The recorder clock differs from the real time by more than 2 minutes; footage timestamps will be wrong.","ta":"DVR நேரம் 2 நிமிடங்களுக்கு மேல் வேறுபடுகிறது."}',
   'DVR time vs NTP > 120 s (V07, BL-02)', 'medium', '{"max_drift_s":120}', 86400, true),
  ('platform.health.recorder_unreachable', 'platform.health', '{"en":"DVR management unreachable","ta":"DVR மேலாண்மை இணைப்பு இல்லை"}',
   '{"en":"The recorder health API does not answer.","ta":"DVR நிலை API பதிலளிக்கவில்லை."}',
   'Recorder HTTP API unreachable / erroring (BL-02)', 'medium', '{}', 21600, true),
  ('platform.health.recorder_auth_failed', 'platform.health', '{"en":"DVR API password rejected","ta":"DVR API கடவுச்சொல் நிராகரிக்கப்பட்டது"}',
   '{"en":"Health polling stopped after repeated login failures to avoid locking the DVR.","ta":"DVR பூட்டப்படாமல் இருக்க நிலை சோதனை நிறுத்தப்பட்டது."}',
   'Recorder API auth failures / account locked (V02, BL-02)', 'high', '{}', 86400, true),
  ('platform.health.recorder_unsupported', 'platform.health', '{"en":"DVR health API not supported","ta":"DVR நிலை API ஆதரிக்கப்படவில்லை"}',
   '{"en":"Only stream liveness can be checked for this recorder.","ta":"இந்த DVR-க்கு வீடியோ இணைப்பு மட்டுமே சோதிக்கப்படும்."}',
   'Recorder without a health API (info only)', 'info', '{}', 86400, false),
  ('platform.health.recorder_offline_armed', 'platform.health', '{"en":"DVR went offline while the shop is armed","ta":"கடை பூட்டியிருக்கும்போது DVR இணைப்பு துண்டிக்கப்பட்டது"}',
   '{"en":"All streams of a recorder dropped while armed: possible sabotage.","ta":"பூட்டிய நேரத்தில் DVR இணைப்பு போனது: நாசவேலை சாத்தியம்."}',
   'stream-gateway: recorder offline while armed (BL-01)', 'critical', '{}', 600, true),
  ('platform.health.image_quality', 'platform.health', '{"en":"Poor camera image quality","ta":"கேமரா படத் தரம் குறைவு"}',
   '{"en":"Blur, dirty lens, IR failure, obstruction or view shift persisted for 15 minutes.","ta":"மங்கல் / அழுக்கு லென்ஸ் / IR பழுது / மறைப்பு 15 நிமிடம் நீடித்தது."}',
   'vision-worker image-quality persistence (BL-20); auto-resolved by the gateway when reports are clean', 'low',
   '{"persist_s":900,"clear_s":1800}', 86400, true),
  ('platform.emergency.drill', 'platform.emergency', '{"en":"Panic-chain drill","ta":"அவசர அழைப்பு பயிற்சி"}',
   '{"en":"Scheduled drill of the panic call chain. Messages are marked DRILL.","ta":"அவசர அழைப்பு சங்கிலியின் பயிற்சி. செய்திகள் பயிற்சி எனக் குறிக்கப்படும்."}',
   'Gateway drill runner (BL-10): alert.raise with flags.drill', 'high', '{}', 0, true)
  ) as v(id, pack, name, descr, logic, sev, th, cool, emits)
on conflict (id) do nothing;

-- 4. custom prompt rules (BL-11) ----------------------------------------------------
alter table public.rule_definitions add column if not exists custom_tenant_id uuid references public.tenants(id) on delete cascade;
alter table public.rule_definitions drop constraint if exists rule_definitions_id_check;
alter table public.rule_definitions drop constraint if exists rule_definitions_pack_check;
alter table public.rule_definitions drop constraint if exists rule_definitions_vertical_check;
alter table public.rule_definitions drop constraint if exists rule_definitions_custom_shape;
alter table public.rule_definitions add constraint rule_definitions_id_check check (
  id ~ '^(jewellery|logistics|platform)\.[a-z_]+\.[a-z0-9_]+$' or id ~ '^custom\.[a-z0-9_]+\.[a-z0-9_]{1,48}$');
alter table public.rule_definitions add constraint rule_definitions_pack_check check (pack ~ '^(jewellery|logistics|platform|custom)\.[a-z0-9_]+$');
alter table public.rule_definitions add constraint rule_definitions_vertical_check check (vertical in ('jewellery','logistics','platform','custom'));
alter table public.rule_definitions add constraint rule_definitions_custom_shape check ((vertical = 'custom') = (custom_tenant_id is not null));
create index if not exists rule_definitions_custom_tenant_idx on public.rule_definitions (custom_tenant_id) where custom_tenant_id is not null;
comment on column public.rule_definitions.custom_tenant_id is
  'BL-11: owner tenant of a custom.* prompt rule (null = platform catalogue). Created by wm.ensure_custom_rule_definition().';

drop policy if exists rule_definitions_select on public.rule_definitions;
create policy rule_definitions_select on public.rule_definitions for select to authenticated using (
  custom_tenant_id is null or custom_tenant_id = any (wm.my_tenant_ids()) or (select wm.is_platform_staff()));

create or replace function wm.ensure_custom_rule_definition() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_spec jsonb; v_owner uuid; v_name text; v_sev text; v_pack text;
begin
  if new.rule_id not like 'custom.%' then
    return new;
  end if;
  if new.rule_id !~ '^custom\.[a-z0-9_]+\.[a-z0-9_]{1,48}$' then
    raise exception 'invalid custom rule id %', new.rule_id using errcode = 'check_violation';
  end if;
  select custom_tenant_id into v_owner from public.rule_definitions where id = new.rule_id;
  if found and v_owner is distinct from new.tenant_id then
    raise exception 'custom rule id % belongs to another tenant', new.rule_id using errcode = 'unique_violation';
  end if;
  v_spec := coalesce(new.thresholds -> 'spec', '{}'::jsonb);
  v_name := left(coalesce(nullif(btrim(v_spec ->> 'name'), ''), nullif(btrim(v_spec ->> 'prompt'), ''), new.rule_id), 120);
  v_sev := coalesce(new.severity::text, v_spec ->> 'severity', 'medium');
  if v_sev not in ('info','low','medium','high','critical') then v_sev := 'medium'; end if;
  v_pack := 'custom.' || split_part(new.rule_id, '.', 2);
  insert into public.rule_definitions (id, pack, vertical, name, description, logic, default_severity, default_thresholds, default_cooldown_s,
    default_schedule_kind, emits_alert, phase, difficulty, verification_default, custom_tenant_id)
  values (new.rule_id, v_pack, 'custom', jsonb_build_object('en', v_name, 'ta', v_name),
          jsonb_build_object('en', coalesce(v_spec ->> 'prompt', '')), 'BL-11 prompt rule (vision-worker CustomRule)', v_sev::public.severity, '{}'::jsonb, 300,
          'always', true, 'v2', 'medium',
          case when v_spec ? 'vlm' or v_spec ? 'vlm_question' then '{"mode":"vlm","min_score":0.6,"frames":4}'::jsonb else '{"mode":"none"}'::jsonb end,
          new.tenant_id)
  on conflict (id) do update set name = excluded.name, description = excluded.description,
     default_severity = excluded.default_severity, verification_default = excluded.verification_default,
     enabled = true, updated_at = now();
  return new;
end $$;
revoke all on function wm.ensure_custom_rule_definition() from public, anon, authenticated;
drop trigger if exists trg_rule_configs_custom on public.rule_configs;
create trigger trg_rule_configs_custom before insert or update of rule_id, thresholds, severity, enabled on public.rule_configs
  for each row execute function wm.ensure_custom_rule_definition();

-- 5. §6 mismatches -------------------------------------------------------------------------
-- camera_quality is hourly history (one row per camera-hour, latest report of
-- the hour wins); "latest per camera" is this view.
create or replace view public.camera_quality_latest with (security_invoker = true) as
  select distinct on (q.camera_id) q.* from public.camera_quality q order by q.camera_id, q.checked_at desc;
comment on view public.camera_quality_latest is 'Latest camera_quality row per camera (camera_quality keeps hourly history).';
grant select on public.camera_quality_latest to authenticated, service_role;

-- shipment proof WhatsApp send (notifier POST /internal/v1/shares/whatsapp)
alter table public.shipment_shares add column if not exists wa_status text
  check (wa_status is null or wa_status in ('sent','failed','unavailable'));
alter table public.shipment_shares add column if not exists wa_message_id text check (wa_message_id is null or length(wa_message_id) <= 256);
alter table public.shipment_shares add column if not exists wa_error text check (wa_error is null or length(wa_error) <= 500);

-- drills exercise the notifier: the drill alert and its outcome
alter table public.emergency_drills add column if not exists alert_id uuid;
alter table public.emergency_drills add column if not exists result jsonb not null default '{}'::jsonb check (jsonb_typeof(result) = 'object');
create index if not exists emergency_drills_alert_idx on public.emergency_drills (alert_id) where alert_id is not null;

-- payment links: provider reference for webhook mapping
alter table public.payment_links add column if not exists paid_at timestamptz;

-- ---------------------------------------------------------------------------
-- Arm override storage (contracts README §6 "arm state storage"): sites.armed
-- null = follow the schedule, as documented on the column since v1.2. The
-- v1.2 column was created NOT NULL DEFAULT false, which made "back to schedule"
-- impossible; rows never explicitly armed/disarmed follow the schedule.
alter table public.sites alter column armed drop default;
alter table public.sites alter column armed drop not null;
update public.sites set armed = null where armed = false and armed_at is null;
alter table public.sites add column if not exists armed_source text
  check (armed_source is null or armed_source in ('web','mobile','whatsapp','api','system','auto','assistant','schedule'));
comment on column public.sites.armed_source is
  'Who set the current arm override (GET /sites/{id}/arm-state "source"); null with armed = null (schedule).';
