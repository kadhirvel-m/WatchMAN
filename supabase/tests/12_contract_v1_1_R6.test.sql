-- Contract v1.1 resolution R6 (database additions): enums, resolve acks, push
-- subscriptions, rule ids, permissions, face-template RPC, model pins, assistant
-- bucket, tenant hard delete, clock offset, evidence signature, ops heartbeat,
-- realtime publication.
begin;
select plan(66);

create temp table ids as select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as a, 'bbbbbbbb-0000-0000-0000-000000000001'::uuid as b,
  'aaaaaaaa-0000-0000-0001-000000000001'::uuid as a1, 'aaaaaaaa-0000-0000-0001-000000000002'::uuid as a2,
  '11111111-0000-0000-0000-000000000001'::uuid as owner_a, '22222222-0000-0000-0000-000000000001'::uuid as owner_b,
  '33333333-0000-0000-0000-000000000001'::uuid as mgr_a1, '44444444-0000-0000-0000-000000000001'::uuid as viewer_a;
grant select on ids to public;

-- ---------------------------------------------------------------- enums (R3/R6)
select ok('suppressed' = any (enum_range(null::public.delivery_status)::text[])
          and 'opted_out' = any (enum_range(null::public.delivery_status)::text[]), 'delivery_status has suppressed + opted_out');
select ok('resolve' = any (enum_range(null::public.ack_action)::text[]), 'ack_action has resolve');
select ok('system' = any (enum_range(null::public.ack_via)::text[]), 'ack_via has system');
select lives_ok($$insert into public.alert_deliveries (alert_id, tenant_id, channel, status, at)
                  select id, tenant_id, 'whatsapp', 'suppressed', now() from public.alerts where site_id = 'aaaaaaaa-0000-0000-0001-000000000001' limit 1$$,
                'delivery receipt with status suppressed');
select lives_ok($$insert into public.alert_deliveries (alert_id, tenant_id, channel, status, at)
                  select id, tenant_id, 'whatsapp', 'opted_out', now() from public.alerts where site_id = 'aaaaaaaa-0000-0000-0001-000000000001' limit 1$$,
                'delivery receipt with status opted_out');

-- ---------------------------------------------------------------- resolve acks
insert into public.alerts (tenant_id, site_id, rule_id, severity, title, dedupe_key) values
  ((select a from ids), (select a1 from ids), 'platform.health.site_offline', 'high', '{"en":"Site offline","ta":"x"}', 'r6-site-offline-1'),
  ((select a from ids), (select a1 from ids), 'platform.health.site_offline', 'high', '{"en":"Site offline","ta":"x"}', 'r6-site-offline-2'),
  ((select a from ids), (select a2 from ids), 'platform.health.site_offline', 'high', '{"en":"Site offline","ta":"x"}', 'r6-site-offline-3');

select tests.as_service();
insert into public.alert_acks (alert_id, tenant_id, user_id, action, via)
  select id, tenant_id, null, 'resolve', 'system' from public.alerts where dedupe_key = 'r6-site-offline-1';
select tests.as_postgres();
select is((select status::text from public.alerts where dedupe_key = 'r6-site-offline-1'), 'resolved', 'auto-resolve (resolve, via system) resolves the alert');
select ok((select resolved_at is not null and acknowledged_at is null and next_escalation_at is null
             from public.alerts where dedupe_key = 'r6-site-offline-1'), 'resolve sets resolved_at, is not counted as an acknowledgement');

select tests.authenticate_as((select viewer_a from ids));
select throws_ok(format($$insert into public.alert_acks (alert_id, tenant_id, user_id, action, via) values (%L, %L, %L, 'resolve', 'web')$$,
                 (select id from public.alerts where dedupe_key = 'r6-site-offline-2'), (select a from ids), (select viewer_a from ids)),
                 '42501', null, 'viewer (alert:ack only) cannot resolve');
select lives_ok(format($$insert into public.alert_acks (alert_id, tenant_id, user_id, action, via) values (%L, %L, %L, 'ack', 'web')$$,
                 (select id from public.alerts where dedupe_key = 'r6-site-offline-2'), (select a from ids), (select viewer_a from ids)),
                 'viewer can still acknowledge');
select throws_ok(format($$insert into public.alert_acks (alert_id, tenant_id, user_id, action, via) values (%L, %L, %L, 'ack', 'system')$$,
                 (select id from public.alerts where dedupe_key = 'r6-site-offline-2'), (select a from ids), (select viewer_a from ids)),
                 '42501', null, 'end users cannot write via=system acks');
select tests.as_postgres();

select tests.authenticate_as((select mgr_a1 from ids));
select lives_ok(format($$insert into public.alert_acks (alert_id, tenant_id, user_id, action, via) values (%L, %L, %L, 'resolve', 'mobile')$$,
                 (select id from public.alerts where dedupe_key = 'r6-site-offline-2'), (select a from ids), (select mgr_a1 from ids)),
                 'site manager (alert:manage on A1) can resolve an A1 alert');
select throws_ok(format($$insert into public.alert_acks (alert_id, tenant_id, user_id, action, via) values (%L, %L, %L, 'resolve', 'mobile')$$,
                 (select id from public.alerts where dedupe_key = 'r6-site-offline-3'), (select a from ids), (select mgr_a1 from ids)),
                 '42501', null, 'site manager A1 cannot resolve an A2 alert');
select tests.as_postgres();
select ok((select status = 'resolved' and resolved_by = (select mgr_a1 from ids) and acknowledged_by = (select viewer_a from ids)
             from public.alerts where dedupe_key = 'r6-site-offline-2'), 'manual resolve keeps the earlier acknowledgement, records resolver');

-- ---------------------------------------------------------------- push_subscriptions
select has_table('public', 'push_subscriptions', 'push_subscriptions exists');
select columns_are('public', 'push_subscriptions',
  array['id','tenant_id','user_id','platform','token','keys','device_label','app_version','locale','created_at','updated_at','last_seen_at','revoked_at'],
  'push_subscriptions columns');
select ok((select relrowsecurity from pg_class where oid = 'public.push_subscriptions'::regclass), 'push_subscriptions has RLS');

select tests.authenticate_as((select owner_a from ids));
select is(tests.count_where('push_subscriptions', format('user_id <> %L', (select owner_a from ids))), 0::bigint, 'user sees only own push subscriptions');
select lives_ok(format($$insert into public.push_subscriptions (tenant_id, user_id, platform, token, keys)
                         values (%L, %L, 'webpush', 'https://fcm.googleapis.com/fcm/send/abc123', '{"p256dh":"BNc","auth":"tBH"}')$$,
                       (select a from ids), (select owner_a from ids)), 'user registers own web push subscription');
select throws_ok(format($$insert into public.push_subscriptions (tenant_id, user_id, platform, token) values (%L, %L, 'fcm', 'fcm-token-for-someone-else')$$,
                        (select a from ids), (select viewer_a from ids)), '42501', null, 'user cannot register a token for another user');
select throws_ok(format($$insert into public.push_subscriptions (tenant_id, user_id, platform, token) values (%L, %L, 'fcm', 'fcm-token-in-tenant-b')$$,
                        (select b from ids), (select owner_a from ids)), '42501', null, 'user cannot register in a tenant without membership');
select throws_ok(format($$insert into public.push_subscriptions (tenant_id, user_id, platform, token) values (%L, %L, 'webpush', 'http://insecure.example/x')$$,
                        (select a from ids), (select owner_a from ids)), '23514', null, 'web push needs https endpoint + keys');
select throws_ok(format($$insert into public.push_subscriptions (tenant_id, user_id, platform, token) values (%L, %L, 'sms', 'xxxxxxxxxxxx')$$,
                        (select a from ids), (select owner_a from ids)), '23514', null, 'platform limited to expo|fcm|apns|webpush');
select tests.as_postgres();
select tests.authenticate_as((select viewer_a from ids));
select is(tests.exec_count(format($$update public.push_subscriptions set revoked_at = now() where user_id = %L returning 1$$, (select owner_a from ids))),
          0::bigint, 'user cannot revoke another user''s subscription');
select tests.as_postgres();
select throws_ok($$insert into public.push_subscriptions (tenant_id, user_id, platform, token)
                   select tenant_id, '44444444-0000-0000-0000-000000000001', platform, token from public.push_subscriptions
                    where token = 'ExponentPushToken[ta-fixture-token]'$$,
                 '23505', null, 'one active row per (platform, token)');
select tests.as_anon();
select throws_ok($$select count(*) from public.push_subscriptions$$, '42501', null, 'anon has no access to push_subscriptions');
select tests.as_postgres();

-- ---------------------------------------------------------------- rule ids (en + ta names)
select is((select count(*)::int from public.rule_definitions
            where id in ('platform.health.site_back_online','platform.emergency.lockdown','platform.emergency.panic','platform.notify.digest')
              and name ? 'en' and name ? 'ta' and length(name ->> 'ta') > 0 and description ? 'ta'), 4, 'R6 rule ids exist with en + ta names');
select is((select default_severity::text from public.rule_definitions where id = 'platform.emergency.lockdown'), 'critical', 'lockdown is critical');
select ok((select (verification_default ->> 'bypass_maintenance')::boolean from public.rule_definitions where id = 'platform.emergency.lockdown'),
          'lockdown bypasses maintenance (N06)');

-- ---------------------------------------------------------------- permissions
select is((select count(*)::int from public.permissions where key in
            ('assistant:use','event:read','clip:read','camera:read','site:read','alert:read','alert:ack','attendance:read','vehicle:read','report:read')),
          10, 'R6 permission keys present (identity mapping)');
select ok(wm.has_permission('assistant:use', (select a from ids), null) is not null, 'has_permission accepts assistant:use');
select tests.authenticate_as((select viewer_a from ids));
select ok((select wm.has_permission('assistant:use', (select a from ids), null)) and (select wm.has_permission('alert:ack', (select a from ids), null))
          and not (select wm.has_permission('alert:manage', (select a from ids), null)), 'viewer: assistant:use + alert:ack, not alert:manage (resolve)');
select tests.as_postgres();

-- ---------------------------------------------------------------- vision_staff_face_templates
select has_function('public', 'vision_staff_face_templates', array['uuid'], 'RPC vision_staff_face_templates(uuid) exists');
select ok(not has_function_privilege('authenticated', 'public.vision_staff_face_templates(uuid)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.vision_staff_face_templates(uuid)', 'EXECUTE')
          and has_function_privilege('service_role', 'public.vision_staff_face_templates(uuid)', 'EXECUTE'), 'RPC is service_role only');
select tests.authenticate_as((select owner_a from ids));
select throws_ok($$select * from public.vision_staff_face_templates('aaaaaaaa-0000-0000-0000-000000000001')$$, '42501', null,
                 'tenant owner cannot call the face-template RPC');
select tests.as_service();
select is((select count(*)::int from public.vision_staff_face_templates((select a from ids)) where consent_active and embedding is not null and encrypted),
          (select count(*)::int from public.staff_face_templates where tenant_id = (select a from ids)), 'service gets every active template of the tenant (ciphertext)');
select is((select count(*)::int from public.vision_staff_face_templates((select a from ids)) t
            join public.staff s on s.id = t.staff_id where s.tenant_id <> (select a from ids)), 0, 'RPC never returns another tenant''s templates');
select ok((select bool_and(decode(t.embedding, 'base64') = f.template_ciphertext and t.key_id = f.key_id)
             from public.vision_staff_face_templates((select a from ids)) t join public.staff_face_templates f on f.id = t.template_id),
          'embedding = base64(template_ciphertext) with key_id');
select tests.as_postgres();
update public.staff set active = false where tenant_id = (select a from ids) and site_id = (select a1 from ids);
select tests.as_service();
select ok((select bool_and(not consent_active and embedding is null and nonce is null)
             from public.vision_staff_face_templates((select a from ids)) t join public.staff s on s.id = t.staff_id
            where s.site_id = (select a1 from ids)), 'inactive staff: consent_active = false and no ciphertext returned (P10)');
select throws_ok($$select * from public.vision_staff_face_templates(null)$$, '22023', null, 'tenant id is required');
select tests.as_postgres();

-- ---------------------------------------------------------------- feature_flags model pins
select lives_ok($$insert into public.feature_flags (key, enabled, value) values ('model_pin:detector-general', true, '{"version":"1.2.0"}')$$,
                'global model pin accepted');
select lives_ok($$insert into public.feature_flags (key, tenant_id, enabled, value) values ('model_pin:detector-general', 'aaaaaaaa-0000-0000-0000-000000000001', true, '{"version":"1.1.0"}')$$,
                'tenant model pin accepted');
select throws_ok($$insert into public.feature_flags (key, enabled, value) values ('model_pin:face', true, '"1.0.0"')$$, '23514', null,
                 'model pin value must be {"version": ...}');
select throws_ok($$insert into public.feature_flags (key, enabled) values ('other:thing', true)$$, '23514', null, 'colon only allowed for model_pin:');
select is(wm.model_pin('detector-general', (select a from ids), null), '1.1.0', 'tenant pin overrides global');
select is(wm.model_pin('detector-general', (select b from ids), null), '1.2.0', 'global pin applies to other tenants');
update public.feature_flags set enabled = false where key = 'model_pin:detector-general' and tenant_id is not null;
select is(wm.model_pin('detector-general', (select a from ids), null), '1.2.0', 'disabled pin is ignored');

-- ---------------------------------------------------------------- assistant bucket
select ok((select not public and 'audio/wav' = any (allowed_mime_types) from storage.buckets where id = 'assistant'), 'assistant bucket is private, accepts audio');
insert into storage.objects (bucket_id, name)
  select 'assistant', c.tenant_id || '/assistant/' || c.id || '/reply.wav' from public.conversations c where c.tenant_id in ((select a from ids), (select b from ids));
select tests.authenticate_as((select owner_a from ids));
select ok((select count(*) from storage.objects where bucket_id = 'assistant') > 0
          and (select count(*) from storage.objects where bucket_id = 'assistant' and name not like 'aaaaaaaa-0000-0000-0000-000000000001/%') = 0,
          'tenant A user reads own assistant audio, never tenant B');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('assistant', 'aaaaaaaa-0000-0000-0000-000000000001/assistant/x/y.wav')$$,
                 '42501', null, 'users cannot write to the assistant bucket');
select tests.as_postgres();
select tests.authenticate_as((select viewer_a from ids));
select is((select count(*) from storage.objects where bucket_id = 'assistant'), 0::bigint, 'viewer cannot read other users'' assistant audio');
select tests.as_postgres();

-- ---------------------------------------------------------------- tenant hard delete
set local wm.kek = 'test-only-key-encryption-key-0123456789abcdef';
insert into public.tenants (id, slug, name, vertical, status) values ('cccccccc-0000-0000-0000-000000000001', 'gone-traders', 'Gone Traders', 'jewellery', 'active');
insert into public.sites (id, tenant_id, code, name) values ('cccccccc-0000-0000-0001-000000000001', 'cccccccc-0000-0000-0000-000000000001', 'C1', 'Gone');
select tests.populate_site('cccccccc-0000-0000-0000-000000000001', 'cccccccc-0000-0000-0001-000000000001', (select owner_a from ids), 'c1');
update public.zones set name = 'Door 2' where tenant_id = 'cccccccc-0000-0000-0000-000000000001';
select ok((select count(*) from public.config_versions where tenant_id = 'cccccccc-0000-0000-0000-000000000001') > 0, 'config history exists before delete');
insert into public.legal_holds (tenant_id, scope, reason) values ('cccccccc-0000-0000-0000-000000000001', 'tenant', 'police case');
select throws_ok($$delete from public.tenants where id = 'cccccccc-0000-0000-0000-000000000001'$$, '23000', null, 'active legal hold blocks tenant hard delete');
update public.legal_holds set released_at = now() where tenant_id = 'cccccccc-0000-0000-0000-000000000001';
select lives_ok($$delete from public.tenants where id = 'cccccccc-0000-0000-0000-000000000001'$$, 'tenant hard delete cascades (config_versions FK no longer blocks)');
select is((select count(*)::int from public.config_versions where tenant_id = 'cccccccc-0000-0000-0000-000000000001')
        + (select count(*)::int from public.cameras where tenant_id = 'cccccccc-0000-0000-0000-000000000001'), 0, 'no tenant rows left behind');
select is((select string_agg(conrelid::regclass::text, ',' order by conrelid::regclass::text) from pg_constraint
            where contype = 'f' and confrelid = 'public.tenants'::regclass and confdeltype <> 'c'),
          'commissions,invoices,payments', 'only GST financial records restrict tenant deletion (by design)');

-- ---------------------------------------------------------------- recorders.clock_offset_ms (V07)
create temp table r0 as select r.id, r.config_version,
  (select count(*) from public.config_versions c where c.entity_id = r.id) as nver,
  (select count(*) from public.audit_logs l where l.resource_id = r.id::text) as naud
  from public.recorders r where r.site_id = 'aaaaaaaa-0000-0000-0001-000000000001';
select tests.as_service();
select is(tests.exec_count($$update public.recorders set clock_offset_ms = -1834, last_seen_at = now()
                             where site_id = 'aaaaaaaa-0000-0000-0001-000000000001' returning 1$$), 1::bigint, 'service writes recorders.clock_offset_ms');
select tests.as_postgres();
select ok((select r.clock_offset_ms = -1834 and r.config_version = r0.config_version
                  and (select count(*) from public.config_versions c where c.entity_id = r.id) = r0.nver
                  and (select count(*) from public.audit_logs l where l.resource_id = r.id::text) = r0.naud
             from public.recorders r join r0 on r0.id = r.id),
          'clock offset write does not bump config_version, snapshot or audit');
update public.recorders set name = 'DVR a1 renamed' where site_id = 'aaaaaaaa-0000-0000-0001-000000000001';
select ok((select r.config_version = r0.config_version + 1 from public.recorders r join r0 on r0.id = r.id), 'real config change still bumps config_version');

-- ---------------------------------------------------------------- evidence signature
select throws_ok($$update public.evidence_packs set signature = 'base64-ed25519-sig', signing_key_id = 'k1' where title = 'Pack a2'$$, '23514', null,
                 'signature must be hmac-sha256:<hex> (or ed25519:<b64>)');
select lives_ok($$update public.evidence_packs set signature = 'hmac-sha256:' || repeat('ab', 32), signing_key_id = 'k1' where title = 'Pack a2'$$,
                'HMAC-SHA256 signature accepted');
select ok(col_description('public.evidence_packs'::regclass,
            (select attnum from pg_attribute where attrelid = 'public.evidence_packs'::regclass and attname = 'signature')::int) ilike '%HMAC-SHA256%',
          'evidence_packs.signature comment says HMAC-SHA256');

-- ---------------------------------------------------------------- ops heartbeat + metrics role
select has_table('wm_ops', 'heartbeat', 'wm_ops.heartbeat exists');
select ok(exists (select 1 from pg_roles r where r.rolname = 'wm_metrics' and r.rolcanlogin)
          and pg_has_role('wm_metrics', 'pg_monitor', 'USAGE'), 'wm_metrics login role is a member of pg_monitor');
select ok(has_table_privilege('wm_metrics', 'wm_ops.heartbeat', 'SELECT')
          and not has_table_privilege('wm_metrics', 'wm_ops.heartbeat', 'UPDATE')
          and not has_table_privilege('wm_metrics', 'public.tenants', 'SELECT')
          and not has_schema_privilege('authenticated', 'wm_ops', 'USAGE')
          and not has_schema_privilege('anon', 'wm_ops', 'USAGE'), 'wm_metrics reads heartbeat only; wm_ops closed to API roles');

-- ---------------------------------------------------------------- realtime
select ok((select pubviaroot from pg_publication where pubname = 'supabase_realtime'), 'realtime publishes via partition root (events)');
select ok((select count(*) = 2 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public'
             and tablename in ('alerts','camera_health')), 'realtime covers alerts + camera_health');

select * from finish();
rollback;
