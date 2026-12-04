-- Migration 20261205000100 (contract v1.2.1 gap closing): deterrence results,
-- face enrolment RPCs with consent re-check (P10), health / drill rule rows,
-- tenant-owned custom prompt rules, camera_quality_latest, shipment WhatsApp.
begin;
select plan(28);

create temp table ids as select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as a, 'bbbbbbbb-0000-0000-0000-000000000001'::uuid as b,
  'aaaaaaaa-0000-0000-0001-000000000001'::uuid as a1, 'bbbbbbbb-0000-0000-0001-000000000001'::uuid as b1,
  '11111111-0000-0000-0000-000000000001'::uuid as owner_a, '22222222-0000-0000-0000-000000000001'::uuid as owner_b;
grant select on ids to public;

-- 1. health / drill catalogue rows exist (events of these rules are never DLQ'd)
select is((select count(*)::int from public.rule_definitions where id in ('platform.health.hdd_error','platform.health.recording_stopped',
  'platform.health.recording_gap','platform.health.clock_drift','platform.health.recorder_unreachable','platform.health.recorder_auth_failed',
  'platform.health.recorder_unsupported','platform.health.recorder_offline_armed','platform.health.image_quality','platform.emergency.drill')
  and name ? 'ta' and length(name ->> 'ta') > 0), 10, 'recorder health, image quality and drill rules exist with Tamil names');
select is((select emits_alert from public.rule_definitions where id = 'platform.health.recorder_unsupported'), false, 'unsupported recorder API is info only');

-- 2. custom prompt rules: enabling one creates a tenant-owned definition
select tests.as_service();
create temp table cam as select id, site_id from public.cameras where tenant_id = (select a from ids) limit 1;
grant select on cam to public;
select lives_ok(format($$insert into public.rule_configs (tenant_id, site_id, camera_id, rule_id, thresholds, enabled)
  values (%L, %L, %L, 'custom.prompt.sit_on_counter', '{"spec":{"name":"Sitting on the gold counter","classes":["person"],"severity":"high"}}', true)$$,
  (select a from ids), (select site_id from cam), (select id from cam)), 'a custom.* rule config can be enabled (definition auto-created)');
select is((select custom_tenant_id from public.rule_definitions where id = 'custom.prompt.sit_on_counter'), (select a from ids), 'custom definition is owned by the tenant');
select is((select name ->> 'en' from public.rule_definitions where id = 'custom.prompt.sit_on_counter'), 'Sitting on the gold counter', 'custom definition takes the spec name');
select is((select default_severity::text from public.rule_definitions where id = 'custom.prompt.sit_on_counter'), 'high', 'custom definition takes the spec severity');
select throws_ok(format($$insert into public.rule_configs (tenant_id, site_id, rule_id, thresholds) values (%L, %L, 'custom.prompt.sit_on_counter', '{}')$$,
  (select b from ids), (select b1 from ids)), '23505', null, 'another tenant cannot reuse a custom rule id');
select throws_ok($$insert into public.rule_definitions (id, pack, vertical, name, logic, default_severity, phase, difficulty)
  values ('custom.prompt.orphan', 'custom.prompt', 'custom', '{"en":"x","ta":"x"}', 'x', 'low', 'v2', 'easy')$$, '23514', null,
  'a custom definition needs an owner tenant');
select tests.authenticate_as((select owner_b from ids));
select is(tests.count_where('rule_definitions', $$id = 'custom.prompt.sit_on_counter'$$), 0::bigint, 'tenant B cannot see tenant A custom rule');
select ok(tests.count_where('rule_definitions', $$id = 'platform.health.hdd_error'$$) = 1, 'platform catalogue stays visible to everyone');
select tests.authenticate_as((select owner_a from ids));
select is(tests.count_where('rule_definitions', $$id = 'custom.prompt.sit_on_counter'$$), 1::bigint, 'tenant A sees its own custom rule');

-- 3. face enrolment RPCs
select tests.as_service();
create temp table fe as select s.id as staff, c.id as consent from public.staff s join public.staff_consents c on c.staff_id = s.id
  where s.tenant_id = (select a from ids) and c.purpose = 'face_attendance' and c.status = 'granted' limit 1;
grant select on fe to public;
insert into public.face_enrolment_jobs (id, tenant_id, staff_id, consent_id, photo_keys)
  select 'fe000000-0000-4000-8000-000000000001', (select a from ids), staff, consent, array[(select a from ids)::text || '/face-enrolment/x/1.jpg'] from fe;
select ok(public.vision_face_consent_active((select a from ids), (select staff from fe), (select consent from fe)), 'consent RPC: active consent');
select is(public.vision_start_face_enrolment((select a from ids), 'fe000000-0000-4000-8000-000000000001') ->> 'consent_active', 'true', 'start RPC claims the job');
select is(public.vision_start_face_enrolment((select b from ids), 'fe000000-0000-4000-8000-000000000001'), null, 'start RPC never returns another tenant''s job');
select is(public.vision_complete_face_enrolment((select a from ids), 'fe000000-0000-4000-8000-000000000001',
  jsonb_build_array(jsonb_build_object('ciphertext_b64', encode(extensions.gen_random_bytes(528), 'base64'), 'nonce_b64', encode(extensions.gen_random_bytes(12), 'base64'),
  'key_id', 'k1', 'quality_score', 0.9))) ->> 'status', 'enrolled', 'complete RPC stores the encrypted template');
select is((select count(*)::int from public.staff_face_templates where staff_id = (select staff from fe)), 1, 'new templates replace the old ones');
select is(public.vision_complete_face_enrolment((select a from ids), 'fe000000-0000-4000-8000-000000000001', '[]'::jsonb) ->> 'replayed', 'true',
  'a redelivered completion is idempotent');
-- consent withdrawn while a second job is in flight: nothing is stored
insert into public.face_enrolment_jobs (id, tenant_id, staff_id, consent_id) select 'fe000000-0000-4000-8000-000000000002', (select a from ids), staff, consent from fe;
update public.staff_consents set status = 'withdrawn', withdrawn_at = now() where id = (select consent from fe);
select is((select count(*)::int from public.staff_face_templates where staff_id = (select staff from fe)), 0, 'withdrawal deletes templates at once (P10)');
select is(public.vision_complete_face_enrolment((select a from ids), 'fe000000-0000-4000-8000-000000000002',
  jsonb_build_array(jsonb_build_object('ciphertext_b64', encode(extensions.gen_random_bytes(528), 'base64'), 'key_id', 'k1'))) ->> 'error', 'consent_inactive',
  'completion after withdrawal fails with consent_inactive');
select is((select count(*)::int from public.staff_face_templates where staff_id = (select staff from fe)), 0, 'no template stored without consent');
-- consent lapsing by time is swept
select tests.as_postgres();
select ok(wm.purge_inactive_face_templates() >= 0, 'P10 sweep runs');

-- 4. deterrence results and quality latest view
select lives_ok($$update public.deterrence_triggers set exec_status = 'ok', executed_at = now(), exec_result = '{"api":"hikvision_isapi"}' where false$$,
  'deterrence triggers carry driver results');
select throws_ok($$update public.deterrence_triggers set exec_status = 'exploded' where true$$, '23514', null, 'exec_status is constrained');
select has_view('public', 'camera_quality_latest', 'camera_quality_latest view exists');

-- 5. arm state: null = follow schedule, armed_source vocabulary
select col_is_null('public', 'sites', 'armed', 'sites.armed is nullable (null = follow schedule)');
select col_hasnt_default('public', 'sites', 'armed', 'sites.armed has no default');
select lives_ok($$update public.sites set armed = null, armed_source = 'schedule' where id = (select a1 from ids)$$,
  'a site can follow its schedule with source schedule');
select throws_ok($$update public.sites set armed_source = 'telepathy' where id = (select a1 from ids)$$, '23514', null,
  'armed_source is constrained');

select * from finish();
rollback;
