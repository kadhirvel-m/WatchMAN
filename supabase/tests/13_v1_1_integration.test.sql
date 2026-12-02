-- v1.1 integration gaps (migration 20261202000400 + reference 20261202000500):
-- min_push_severity, camera-scoped emergencies, emergency_action decision,
-- plate_seen catalog row + vehicle_movement alias, surveys bucket RLS.
begin;
select plan(38);

create temp table ids as select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as a, 'bbbbbbbb-0000-0000-0000-000000000001'::uuid as b,
  'aaaaaaaa-0000-0000-0001-000000000001'::uuid as a1, 'aaaaaaaa-0000-0000-0001-000000000002'::uuid as a2,
  'bbbbbbbb-0000-0000-0001-000000000001'::uuid as b1,
  '11111111-0000-0000-0000-000000000001'::uuid as owner_a, '22222222-0000-0000-0000-000000000001'::uuid as owner_b,
  '33333333-0000-0000-0000-000000000001'::uuid as mgr_a1, '44444444-0000-0000-0000-000000000001'::uuid as viewer_a,
  '99999999-0000-0000-0000-000000000001'::uuid as tech_a2, 'aaaa0000-0000-0000-0000-00000000000e'::uuid as admin_a,
  (select id from public.cameras where site_id = 'aaaaaaaa-0000-0000-0001-000000000001' limit 1) as cam_a1,
  (select id from public.cameras where site_id = 'aaaaaaaa-0000-0000-0001-000000000002' limit 1) as cam_a2,
  (select id from public.cameras where site_id = 'bbbbbbbb-0000-0000-0001-000000000001' limit 1) as cam_b1;
grant select on ids to public;

-- ------------------------------------------------------------ 1. min_push_severity
select col_type_is('public', 'notification_policies', 'min_push_severity', 'severity', 'notification_policies.min_push_severity is enum severity');
select col_default_is('public', 'notification_policies', 'min_push_severity', 'info', 'min_push_severity defaults to info');
select col_not_null('public', 'notification_policies', 'min_push_severity', 'min_push_severity is NOT NULL');
select tests.authenticate_as((select viewer_a from ids));
select lives_ok($$insert into public.notification_policies (tenant_id, user_id, min_push_severity)
                  values ('aaaaaaaa-0000-0000-0000-000000000001', '44444444-0000-0000-0000-000000000001', 'high')$$,
                'user stores own min_push_severity');
select is((select min_push_severity::text from public.notification_policies where user_id = (select viewer_a from ids)), 'high', 'own row readable');
select throws_ok($$update public.notification_policies set min_push_severity = 'urgent' where user_id = '44444444-0000-0000-0000-000000000001'$$,
                 '22P02', null, 'min_push_severity only accepts severity values');
select tests.as_postgres();

-- ------------------------------------------------------------ 2. camera-scoped emergencies
select has_column('public', 'emergency_states', 'camera_id', 'emergency_states.camera_id exists');
select lives_ok($$insert into public.emergency_states (scope, tenant_id, site_id, camera_id, action, reason, expires_at)
                  select 'camera', a, a1, cam_a1, 'pause_analysis', 'lens cleaning', now() + interval '1 hour' from ids$$,
                'camera-scoped emergency with tenant + site + camera');
select throws_ok($$insert into public.emergency_states (scope, tenant_id, site_id, action, reason, expires_at)
                   select 'camera', a, a1, 'mute', 'no camera', now() + interval '1 hour' from ids$$,
                 '23514', null, 'scope camera requires camera_id');
select throws_ok($$insert into public.emergency_states (scope, tenant_id, camera_id, action, reason, expires_at)
                   select 'camera', a, cam_a1, 'mute', 'no site', now() + interval '1 hour' from ids$$,
                 '23514', null, 'scope camera requires the camera''s site');
select throws_ok($$insert into public.emergency_states (scope, tenant_id, site_id, camera_id, action, reason, expires_at)
                   select 'site', a, a1, cam_a1, 'mute', 'site with camera', now() + interval '1 hour' from ids$$,
                 '23514', null, 'camera_id is only valid with scope camera');
select throws_ok($$insert into public.emergency_states (scope, tenant_id, site_id, camera_id, action, reason, expires_at)
                   select 'camera', a, a2, cam_a1, 'mute', 'wrong site', now() + interval '1 hour' from ids$$,
                 '23503', null, 'camera must belong to the recorded site');
select throws_ok($$insert into public.emergency_states (scope, tenant_id, site_id, camera_id, action, reason, expires_at)
                   select 'camera', a, a1, cam_b1, 'mute', 'cross tenant', now() + interval '1 hour' from ids$$,
                 '23503', null, 'camera of another tenant is rejected (P05)');
select ok(exists (select 1 from wm.active_emergencies((select a from ids), (select a1 from ids), (select cam_a1 from ids))
                   where scope = 'camera' and action = 'pause_analysis'), 'active_emergencies returns the camera row for that camera');
select ok(not exists (select 1 from wm.active_emergencies((select a from ids), (select a1 from ids)) where scope = 'camera'),
          'a camera emergency does not apply to its whole site');
select ok(exists (select 1 from wm.active_emergencies((select a from ids), (select a1 from ids), (select cam_a1 from ids))
                   where scope = 'site' and action = 'mute'), 'site emergencies still apply to the site''s cameras');
select ok(not has_function_privilege('authenticated', 'wm.active_emergencies(uuid, uuid, uuid)', 'EXECUTE'), 'active_emergencies is service-only');

-- RLS: site manager of A1 triggers a camera mute on A1; not on A2; owner B cannot see A's camera rows
select tests.authenticate_as((select owner_a from ids));
select lives_ok($$insert into public.emergency_states (scope, tenant_id, site_id, camera_id, action, reason, actor_id, expires_at)
                  select 'camera', a, a2, cam_a2, 'mute', 'technician on ladder', owner_a, now() + interval '30 minutes' from ids$$,
                'tenant owner triggers a camera mute');
select tests.as_postgres();
select tests.authenticate_as((select owner_b from ids));
select is((select count(*)::int from public.emergency_states where scope = 'camera'), 0, 'owner B sees no tenant A camera emergencies');
select tests.as_postgres();
select tests.authenticate_as((select viewer_a from ids));
select is((select count(*)::int from public.emergency_states where scope = 'camera'), 2, 'viewer A (emergency:read) sees camera emergencies of A');
select tests.as_postgres();

-- ------------------------------------------------------------ 3. emergency_action decision
select is((select array_agg(e::text order by e::text) from unnest(enum_range(null::public.emergency_action)) e),
          array['force_escalate','lockdown','mute','panic','pause_analysis'], 'emergency_action keeps start actions only (end_* = ended_at)');
select ok(obj_description('public.emergency_action'::regtype, 'pg_type') like '%ended_at%', 'emergency_action documents the ended_at semantics');

-- ------------------------------------------------------------ 4. plate_seen + alias
select is((select default_severity::text || ',' || emits_alert || ',' || internal || ',' || (verification_default ->> 'mode') || ',' || (name ? 'ta')
             from public.rule_definitions where id = 'logistics.gate.plate_seen'),
          'info,false,true,none,true', 'logistics.gate.plate_seen: info, no alert, platform-internal, no VLM, en/ta');
select is((select rule_id from public.rule_aliases where alias = 'logistics.gate.vehicle_movement'), 'logistics.gate.plate_seen',
          'vehicle_movement is an alias of plate_seen');
select is(wm.canonical_rule_id('logistics.gate.vehicle_movement'), 'logistics.gate.plate_seen', 'canonical_rule_id resolves the alias');
select is(wm.canonical_rule_id('logistics.gate.detention_exceeded'), 'logistics.gate.detention_exceeded', 'canonical_rule_id passes real ids through');
select tests.as_service();
insert into public.events (tenant_id, site_id, camera_id, rule_id, pack, severity, started_at, detected_at, attributes)
  select b, b1, cam_b1, 'logistics.gate.vehicle_movement', 'logistics.gate', 'info', now() - interval '5 minutes', now(),
         '{"plate":"TN01AB1234","direction":"entry","plate_confidence":0.93}' from ids;
select tests.as_postgres();
select is((select concat_ws(',', rule_id, pack, attributes ->> 'source_rule_id', attributes ->> 'plate') from public.events
            where tenant_id = (select b from ids) and attributes ->> 'plate' = 'TN01AB1234' and attributes ? 'source_rule_id'),
          'logistics.gate.plate_seen,logistics.gate,logistics.gate.vehicle_movement,TN01AB1234',
          'event written with the alias is stored under plate_seen, original id kept in attributes');
select lives_ok($$insert into public.rule_configs (tenant_id, site_id, rule_id) select b, b1, 'logistics.gate.vehicle_movement' from ids$$,
                'rule_config with the alias is accepted');
select is((select count(*)::int from public.rule_configs where tenant_id = (select b from ids) and rule_id = 'logistics.gate.plate_seen'), 1,
          'rule_config alias canonicalised to plate_seen');
select throws_ok($$insert into public.rule_aliases (alias, rule_id) values ('logistics.gate.x_alias', 'logistics.gate.nope')$$,
                 '23503', null, 'alias must point at a catalog rule');
select tests.authenticate_as((select owner_a from ids));
select throws_ok($$insert into public.rule_aliases (alias, rule_id) values ('logistics.gate.evil', 'logistics.gate.plate_seen')$$,
                 '42501', null, 'tenants cannot edit rule aliases');
select tests.as_postgres();

-- ------------------------------------------------------------ 5. surveys bucket
select is((select concat_ws(',', public, file_size_limit, array_to_string(allowed_mime_types, '|')) from storage.buckets where id = 'surveys'),
          'f,5242880,image/jpeg|image/png|image/webp', 'surveys bucket: private, 5 MB, images only');
-- survey at A1 assigned to the A2 technician (no A1 membership) + an unassigned approved survey at A1
insert into public.site_surveys (id, tenant_id, site_id, technician_id, status) select 'cccccccc-0000-0000-0000-00000000005a', a, a1, tech_a2, 'draft' from ids;
insert into public.site_surveys (id, tenant_id, site_id, technician_id, status) select 'cccccccc-0000-0000-0000-00000000005b', a, a1, null, 'approved' from ids;
select tests.authenticate_as((select tech_a2 from ids));
select lives_ok($$insert into storage.objects (bucket_id, name)
                  select 'surveys', a || '/' || a1 || '/cccccccc-0000-0000-0000-00000000005a/p1.jpg' from ids$$,
                'assigned technician uploads to their survey');
select throws_ok($$insert into storage.objects (bucket_id, name)
                   select 'surveys', a || '/' || a1 || '/cccccccc-0000-0000-0000-00000000005b/p1.jpg' from ids$$,
                 '42501', null, 'technician cannot upload to an unassigned survey of another site');
select throws_ok($$insert into storage.objects (bucket_id, name)
                   select 'surveys', a || '/' || a2 || '/cccccccc-0000-0000-0000-00000000005a/p2.jpg' from ids$$,
                 '42501', null, 'path tenant/site must match the survey');
select tests.as_postgres();
select tests.authenticate_as((select admin_a from ids));
select throws_ok($$insert into storage.objects (bucket_id, name)
                   select 'surveys', a || '/' || a1 || '/cccccccc-0000-0000-0000-00000000005b/p3.jpg' from ids$$,
                 '42501', null, 'approved surveys are immutable, even for tenant admins');
select is((select count(*)::int from storage.objects where bucket_id = 'surveys'), 1, 'tenant admin reads tenant survey photos');
select tests.as_postgres();
select tests.authenticate_as((select viewer_a from ids));
select is((select count(*)::int from storage.objects where bucket_id = 'surveys'), 0, 'viewer (no survey:read) sees no survey photos');
select tests.as_postgres();

select * from finish();
rollback;
