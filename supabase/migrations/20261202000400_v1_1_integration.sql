-- =============================================================================
-- WatchMAN 0019 — v1.1 integration gaps reported by the service builders.
-- Forward-only: earlier migrations are not edited; constraints are swapped
-- explicitly and functions replaced.
--   1. notification_policies.min_push_severity (mobile prefs, contracts §4.1)
--   2. emergency_states: scope 'camera' (camera_id + shape check + FK to the
--      camera of the same tenant/site); wm.active_emergencies(tenant, site, camera)
--   3. emergency_action: decision — NO end_* enum values (documented below)
--   4. rule_aliases catalog + canonicalisation trigger on events / rule_configs
--      (logistics.gate.vehicle_movement -> logistics.gate.plate_seen, R9);
--      rule_definitions.internal flag for platform-internal rules
--   5. storage bucket 'surveys' (<tenant>/<site>/<survey_id>/<file>) + RLS for
--      technicians (assigned survey) and tenant/site survey:write holders
-- Reference rows (plate_seen + alias) live in 20261202000500_reference_v1_1_gate.sql.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Mobile push threshold. The notifier sends push only for alerts with
--    severity >= min_push_severity (per user row, falling back to the site /
--    tenant default row). WhatsApp/SMS/voice are unaffected.
-- ---------------------------------------------------------------------------
alter table public.notification_policies
  add column if not exists min_push_severity public.severity not null default 'info';
comment on column public.notification_policies.min_push_severity is
  'Mobile/web push is sent only for alerts with severity >= this value (contracts §4.1 notification-settings). '
  'Other channels ignore it; quiet hours still apply (critical passthrough).';

-- ---------------------------------------------------------------------------
-- 2. Camera-scoped emergencies (cmd.emergency scope {type:"camera"}).
--    A camera-scoped row always records its site (RBAC on site memberships and
--    display), so existing site-based RLS policies apply unchanged.
-- ---------------------------------------------------------------------------
alter table public.emergency_states add column if not exists camera_id uuid;

-- cameras(tenant_id, site_id, id) is unique because id is; the composite key lets
-- the FK prove the camera belongs to the recorded tenant AND site.
create unique index if not exists cameras_tenant_site_id_uniq on public.cameras (tenant_id, site_id, id);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'emergency_states_camera_fk') then
    alter table public.emergency_states
      add constraint emergency_states_camera_fk foreign key (tenant_id, site_id, camera_id)
      references public.cameras (tenant_id, site_id, id) on delete cascade;
  end if;
end $$;

alter table public.emergency_states drop constraint if exists emergency_states_scope_check;
alter table public.emergency_states add constraint emergency_states_scope_check
  check (scope in ('global','tenant','site','camera'));
alter table public.emergency_states drop constraint if exists emergency_scope_shape;
alter table public.emergency_states add constraint emergency_scope_shape check (
  (scope = 'global' and tenant_id is null     and site_id is null     and camera_id is null) or
  (scope = 'tenant' and tenant_id is not null and site_id is null     and camera_id is null) or
  (scope = 'site'   and tenant_id is not null and site_id is not null and camera_id is null) or
  (scope = 'camera' and tenant_id is not null and site_id is not null and camera_id is not null));
create index if not exists emergency_states_camera_active on public.emergency_states (camera_id)
  where camera_id is not null and ended_at is null;
comment on column public.emergency_states.camera_id is
  'Set only for scope = camera (site_id is then the camera''s site). cmd.emergency scope {type:"camera", tenant_id, site_id, camera_id}.';

-- Signature change (adds p_camera_id): drop the 2-arg version so calls stay unambiguous.
drop function if exists wm.active_emergencies(uuid, uuid);
create or replace function wm.active_emergencies(p_tenant_id uuid, p_site_id uuid default null, p_camera_id uuid default null)
returns setof public.emergency_states
language sql stable security definer set search_path = '' as $$
  select * from public.emergency_states e
   where e.ended_at is null and e.expires_at > now() and e.started_at <= now()
     and (e.scope = 'global'
          or (e.scope = 'tenant' and e.tenant_id = p_tenant_id)
          or (e.scope = 'site'   and e.tenant_id = p_tenant_id and e.site_id = p_site_id)
          or (e.scope = 'camera' and e.tenant_id = p_tenant_id and e.camera_id = p_camera_id))
$$;
comment on function wm.active_emergencies(uuid, uuid, uuid) is
  'Emergencies in force for (tenant, site, camera): global + tenant + that site + that camera. '
  'Camera-scoped rows are returned only when p_camera_id matches (a camera mute never mutes its site).';
revoke all on function wm.active_emergencies(uuid, uuid, uuid) from public;
grant execute on function wm.active_emergencies(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- 3. emergency_action keeps only the "start" actions. Decision (contracts §1
--    cmd.emergency): unmute / resume_analysis / end_force_escalate /
--    lift_lockdown / end_panic are NOT stored as rows; they end the active row
--    (ended_at, ended_by) and are published on wm.cmd.emergency.* with the end
--    action. One row = one emergency lifecycle, so "active" stays
--    `ended_at is null and expires_at > now()` and the audit log records both
--    transitions (emergency.<action> / emergency.<end_action>).
-- ---------------------------------------------------------------------------
comment on type public.emergency_action is
  'Start actions only (mute, pause_analysis, force_escalate, lockdown, panic). The end actions of cmd.emergency '
  '(unmute, resume_analysis, end_force_escalate, lift_lockdown, end_panic) set emergency_states.ended_at/ended_by '
  'on the active row instead of inserting a row.';
comment on column public.emergency_states.ended_at is
  'Set by the end action of cmd.emergency (unmute / resume_analysis / end_force_escalate / lift_lockdown / end_panic) '
  'or by the expiry sweeper; null = active until expires_at.';

-- ---------------------------------------------------------------------------
-- 4. Rule aliases + platform-internal rules
-- ---------------------------------------------------------------------------
alter table public.rule_definitions add column if not exists internal boolean not null default false;
comment on column public.rule_definitions.internal is
  'Platform-internal rule (e.g. raw ANPR sightings logistics.gate.plate_seen): produced/consumed by services, '
  'never offered in the tenant rule picker and never raises an alert by itself.';

create table if not exists public.rule_aliases (
  alias       text primary key check (alias ~ '^(jewellery|logistics|platform)\.[a-z_]+\.[a-z0-9_]+$'),
  rule_id     text not null references public.rule_definitions(id),
  note        text,
  created_at  timestamptz not null default now(),
  constraint rule_aliases_not_self check (alias <> rule_id)
);
comment on table public.rule_aliases is
  'Legacy / alternative rule ids folded into a canonical rule_definitions id on write (events, rule_configs). '
  'The original id is kept in events.attributes.source_rule_id.';
create index if not exists rule_aliases_rule_idx on public.rule_aliases (rule_id);
alter table public.rule_aliases enable row level security;
revoke all on public.rule_aliases from anon;
grant select on public.rule_aliases to authenticated;
drop policy if exists rule_aliases_select on public.rule_aliases;
create policy rule_aliases_select on public.rule_aliases for select to authenticated using (true);
drop policy if exists rule_aliases_write on public.rule_aliases;
create policy rule_aliases_write on public.rule_aliases for all to authenticated
  using ((select wm.has_global('rule_catalog:write'))) with check ((select wm.has_global('rule_catalog:write')));

create or replace function wm.canonical_rule_id(p_rule_id text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce((select a.rule_id from public.rule_aliases a where a.alias = p_rule_id), p_rule_id)
$$;
revoke all on function wm.canonical_rule_id(text) from public;
grant execute on function wm.canonical_rule_id(text) to authenticated, service_role;

create or replace function wm.canonicalise_event_rule() returns trigger
language plpgsql security definer set search_path = '' as $$
declare canon text;
begin
  select a.rule_id into canon from public.rule_aliases a where a.alias = new.rule_id;
  if canon is not null then
    new.attributes := coalesce(new.attributes, '{}'::jsonb) || jsonb_build_object('source_rule_id', new.rule_id);
    new.rule_id := canon;
    new.pack := (select d.pack from public.rule_definitions d where d.id = canon);
  end if;
  return new;
end $$;

create or replace function wm.canonicalise_rule_config_rule() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.rule_id := coalesce((select a.rule_id from public.rule_aliases a where a.alias = new.rule_id), new.rule_id);
  return new;
end $$;
revoke all on function wm.canonicalise_event_rule(), wm.canonicalise_rule_config_rule() from public;

drop trigger if exists trg_events_canonical_rule on public.events;
create trigger trg_events_canonical_rule before insert or update of rule_id on public.events
  for each row execute function wm.canonicalise_event_rule();
drop trigger if exists trg_rule_configs_canonical_rule on public.rule_configs;
create trigger trg_rule_configs_canonical_rule before insert or update of rule_id on public.rule_configs
  for each row execute function wm.canonicalise_rule_config_rule();

-- ---------------------------------------------------------------------------
-- 5. Storage bucket 'surveys': site-survey photos from the technician app.
--    surveys/<tenant_id>/<site_id>/<survey_id>/<uuid>.<jpg|png|webp>
--    Read : survey:read on the tenant / site, or the assigned technician.
--    Write: survey:write on the tenant / site, or the assigned technician holding
--           survey:write in any scope, while the survey is still editable
--           (draft / rejected). The gateway uploads with the service role.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('surveys','surveys',false, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create or replace function wm.can_access_survey_object(p_perm text, p_name text, p_write boolean default false) returns boolean
language sql stable security definer set search_path = '' as $$
  select wm.path_uuid(p_name, 1) is not null and wm.path_uuid(p_name, 2) is not null and wm.path_uuid(p_name, 3) is not null
     and wm.path_seg(p_name, 4) is not null and wm.path_seg(p_name, 5) is null
     and exists (
       select 1 from public.site_surveys s
        where s.id = wm.path_uuid(p_name, 3) and s.tenant_id = wm.path_uuid(p_name, 1) and s.site_id = wm.path_uuid(p_name, 2)
          and (not p_write or s.status in ('draft','rejected'))
          and (wm.has_permission(p_perm, s.tenant_id, s.site_id)
               or (s.technician_id = (select auth.uid()) and exists (select 1 from wm.my_grants(p_perm)))))
$$;
comment on function wm.can_access_survey_object(text, text, boolean) is
  'Storage RLS for bucket surveys: path <tenant>/<site>/<survey_id>/<file> must name an existing survey of that tenant/site; '
  'caller holds p_perm on the tenant/site or is the assigned technician (with p_perm in any scope). Writes only while draft/rejected.';
revoke all on function wm.can_access_survey_object(text, text, boolean) from public;
grant execute on function wm.can_access_survey_object(text, text, boolean) to authenticated, service_role;

drop policy if exists wm_surveys_read on storage.objects;
create policy wm_surveys_read on storage.objects for select to authenticated
  using (bucket_id = 'surveys' and wm.can_access_survey_object('survey:read', name));
drop policy if exists wm_surveys_insert on storage.objects;
create policy wm_surveys_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'surveys' and wm.can_access_survey_object('survey:write', name, true));
drop policy if exists wm_surveys_update on storage.objects;
create policy wm_surveys_update on storage.objects for update to authenticated
  using (bucket_id = 'surveys' and wm.can_access_survey_object('survey:write', name, true))
  with check (bucket_id = 'surveys' and wm.can_access_survey_object('survey:write', name, true));
drop policy if exists wm_surveys_delete on storage.objects;
create policy wm_surveys_delete on storage.objects for delete to authenticated
  using (bucket_id = 'surveys' and wm.can_access_survey_object('survey:write', name, true));
