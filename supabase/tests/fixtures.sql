-- Deterministic two-tenant fixture covering EVERY tenant-scoped table (test-only).
--   Tenant A (jewellery) sites A1, A2 · Tenant B (logistics) site B1 · Dealer D linked to A
set wm.kek = 'test-only-key-encryption-key-0123456789abcdef';

create or replace function tests.populate_site(p_tenant uuid, p_site uuid, p_user uuid, p_tag text) returns void
language plpgsql as $$
declare
  v_rec uuid; v_cam uuid; v_zone uuid; v_sched uuid; v_esc uuid; v_ev uuid := wm.uuid_v7(); v_ts timestamptz := now() - interval '1 hour';
  v_alert uuid; v_clip uuid; v_staff uuid; v_consent uuid; v_int uuid; v_conv uuid; v_inc uuid; v_ticket uuid; v_erp uuid;
  v_rule text := 'jewellery.security.after_hours_intrusion';
begin
  insert into public.recorders (tenant_id, site_id, name, vendor, host) values (p_tenant, p_site, 'DVR ' || p_tag, 'xmeye', '10.0.0.10') returning id into v_rec;
  insert into public.cameras (tenant_id, site_id, recorder_id, channel, name, kind, analysis_enabled)
    values (p_tenant, p_site, v_rec, 1, 'Cam ' || p_tag, 'entrance', true) returning id into v_cam;
  perform wm.set_camera_credentials(v_cam, 'admin', 'pw-' || p_tag);
  insert into public.camera_health (camera_id, tenant_id, site_id, status, fps_in, reported_at) values (v_cam, p_tenant, p_site, 'online', 3, now());
  insert into public.zones (tenant_id, site_id, camera_id, name, kind, polygon) values (p_tenant, p_site, v_cam, 'Door', 'entrance', '[[0,0],[1,0],[1,1]]') returning id into v_zone;
  insert into public.schedules (tenant_id, site_id, name, windows) values (p_tenant, p_site, 'Hours', '[{"days":[1,2,3,4,5,6],"start":"10:00","end":"21:00"}]') returning id into v_sched;
  insert into public.escalation_policies (tenant_id, site_id, name, levels) values (p_tenant, p_site, 'Default', '[{"level":0,"after_s":0}]') returning id into v_esc;
  insert into public.notification_policies (tenant_id, site_id) values (p_tenant, p_site);
  insert into public.rule_configs (tenant_id, site_id, camera_id, rule_id, zone_ids, schedule_id, escalation_policy_id)
    values (p_tenant, p_site, v_cam, v_rule, array[v_zone], v_sched, v_esc);
  insert into public.site_connectors (tenant_id, site_id, public_key, tunnel_ip)
    values (p_tenant, p_site, rpad(replace(encode(extensions.gen_random_bytes(24), 'base64'), '/', 'A'), 42, 'A') || 'A=', ('10.99.' || (random()*200)::int || '.' || (random()*200)::int)::inet);
  insert into public.site_surveys (tenant_id, site_id, technician_id, upload_mbps) values (p_tenant, p_site, p_user, 8.5);
  insert into public.events (id, tenant_id, site_id, camera_id, rule_id, pack, severity, started_at, detected_at, confidence, zone_ids, snapshot_key)
    values (v_ev, p_tenant, p_site, v_cam, v_rule, 'jewellery.security', 'critical', v_ts, v_ts, 0.91, array[v_zone], p_tenant || '/' || p_site || '/snap.jpg');
  insert into public.event_embeddings (event_id, event_started_at, tenant_id, site_id, camera_id, rule_id, caption, embedding)
    values (v_ev, v_ts, p_tenant, p_site, v_cam, v_rule, 'person at door ' || p_tag,
            (select array_agg(case when i = 1 then 1.0 else 0.0 end)::real[] from generate_series(1,768) i)::extensions.vector);
  insert into public.clips (tenant_id, site_id, camera_id, event_id, event_started_at, from_ts, to_ts, reason, status, storage_key, sha256, size_bytes)
    values (p_tenant, p_site, v_cam, v_ev, v_ts, v_ts - interval '10 seconds', v_ts + interval '10 seconds', 'event', 'ok',
            p_tenant || '/' || p_site || '/' || v_cam || '/clip-' || p_tag || '.mp4', repeat('a', 64), 1000) returning id into v_clip;
  insert into public.evidence_packs (tenant_id, site_id, title, clip_ids, event_ids) values (p_tenant, p_site, 'Pack ' || p_tag, array[v_clip], array[v_ev]);
  insert into public.alerts (tenant_id, site_id, camera_id, event_id, event_started_at, rule_id, severity, title, dedupe_key, clip_id, escalation_policy_id)
    values (p_tenant, p_site, v_cam, v_ev, v_ts, v_rule, 'critical', '{"en":"Intrusion","ta":"ஊடுருவல்"}', 'dk-' || v_ev, v_clip, v_esc) returning id into v_alert;
  insert into public.alert_recipients (alert_id, tenant_id, user_id, phone_e164, channel) values (v_alert, p_tenant, p_user, '+919876500001', 'whatsapp');
  insert into public.alert_deliveries (alert_id, tenant_id, recipient_user_id, channel, provider, provider_message_id, status, at)
    values (v_alert, p_tenant, p_user, 'whatsapp', 'meta', 'wamid.' || p_tag, 'delivered', now());
  insert into public.alert_acks (alert_id, tenant_id, user_id, action, via) values (v_alert, p_tenant, p_user, 'ack', 'whatsapp');
  insert into public.notifications_inbox (tenant_id, user_id, kind, title, alert_id) values (p_tenant, p_user, 'alert', '{"en":"Intrusion"}', v_alert);
  insert into public.staff (tenant_id, site_id, full_name, phone_e164, attendance_mode) values (p_tenant, p_site, 'Staff ' || p_tag, '+919876543210', 'face') returning id into v_staff;
  insert into public.staff_consents (tenant_id, staff_id, notice_version, method) values (p_tenant, v_staff, 'v1', 'signed_paper') returning id into v_consent;
  insert into public.staff_face_templates (tenant_id, staff_id, consent_id, template_ciphertext, nonce, key_id)
    values (p_tenant, v_staff, v_consent, extensions.gen_random_bytes(128), extensions.gen_random_bytes(12), 'k1');
  insert into public.attendance (tenant_id, site_id, staff_id, work_date, first_in_at, source) values (p_tenant, p_site, v_staff, current_date, now(), 'face');
  insert into public.integrations (tenant_id, site_id, kind, name) values (p_tenant, p_site, 'csv_import', 'Bills ' || p_tag) returning id into v_int;
  insert into public.integration_runs (tenant_id, integration_id, status) values (p_tenant, v_int, 'succeeded');
  insert into public.erp_records (tenant_id, site_id, integration_id, record_type, external_id, occurred_at, amount_paise, vehicle_number)
    values (p_tenant, p_site, v_int, 'bill', 'INV-' || p_tag, now(), 500000, 'TN01AB1234') returning id into v_erp;
  insert into public.vehicles_seen (tenant_id, site_id, plate, entry_camera_id, entry_at, erp_record_id) values (p_tenant, p_site, 'TN01AB1234', v_cam, now() - interval '2 hours', v_erp);
  insert into public.maintenance_windows (tenant_id, site_id, starts_at, ends_at, reason) values (p_tenant, p_site, now() + interval '1 day', now() + interval '1 day 2 hours', 'DVR swap');
  insert into public.emergency_states (scope, tenant_id, site_id, action, reason, actor_id, expires_at) values ('site', p_tenant, p_site, 'mute', 'Pooja function', p_user, now() + interval '2 hours');
  insert into public.reports (tenant_id, site_id, kind, period_start, period_end) values (p_tenant, p_site, 'daily_summary', now() - interval '1 day', now());
  insert into public.incidents (kind, tenant_id, site_id, title) values ('security_case', p_tenant, p_site, 'Case ' || p_tag) returning id into v_inc;
  insert into public.incident_timeline (incident_id, tenant_id, actor_id, kind, body) values (v_inc, p_tenant, p_user, 'note', 'opened');
  insert into public.support_tickets (tenant_id, site_id, opened_by, subject) values (p_tenant, p_site, p_user, 'Camera ' || p_tag || ' blurry') returning id into v_ticket;
  insert into public.support_ticket_comments (ticket_id, tenant_id, author_id, body) values (v_ticket, p_tenant, p_user, 'please check');
  insert into public.legal_holds (tenant_id, scope, site_id, reason, released_at) values (p_tenant, 'site', p_site, 'old police case', now());
  insert into public.conversations (tenant_id, user_id, phone_e164, channel) values (p_tenant, p_user, '+919876500001', 'whatsapp') returning id into v_conv;
  insert into public.chat_messages (tenant_id, conversation_id, role, content, wa_message_id) values (p_tenant, v_conv, 'user', 'yesterday alerts?', 'wamid.in.' || p_tag);
end $$;

create or replace function tests.populate_tenant(p_tenant uuid, p_user uuid, p_tag text) returns void
language plpgsql as $$
declare v_sub uuid; v_inv uuid; v_role uuid; v_staff uuid;
begin
  insert into public.subscriptions (tenant_id, plan_id, status, current_period_end)
    values (p_tenant, (select id from public.plans where code = 'jewellery_pro'), 'active', now() + interval '1 month') returning id into v_sub;
  insert into public.subscription_items (subscription_id, tenant_id, plan_id) values (v_sub, p_tenant, (select id from public.plans where code = 'jewellery_retention_90'));
  insert into public.invoices (tenant_id, subscription_id, place_of_supply) values (p_tenant, v_sub, '33') returning id into v_inv;
  insert into public.invoice_lines (invoice_id, tenant_id, description, unit_price_paise) values (v_inv, p_tenant, 'Pro plan', 299900);
  update public.invoices set status = 'issued' where id = v_inv;
  insert into public.payments (tenant_id, invoice_id, provider, provider_payment_id, method, amount_paise, status, captured_at)
    values (p_tenant, v_inv, 'razorpay', 'pay_' || p_tag, 'upi_autopay', 353882, 'captured', now());
  insert into public.api_keys (tenant_id, name, prefix, key_hash, scopes, expires_at)
    values (p_tenant, 'ERP', 'wm_live_' || p_tag || 'abcdef', encode(extensions.digest(p_tag, 'sha256'), 'hex'), array['event:read'], now() + interval '90 days');
  insert into public.feature_flags (key, tenant_id, enabled) values ('search.semantic', p_tenant, true);
  insert into public.ai_provider_configs (tenant_id, task, chain) values (p_tenant, 'assistant', '[{"provider":"vertex-gemini","model":"gemini-2.5-flash"}]');
  insert into public.ai_usage (tenant_id, task, provider, model, status, cost_paise) values (p_tenant, 'verify', 'vertex-gemini', 'gemini-2.5-flash', 'ok', 12.5);
  insert into public.retention_policies (tenant_id, data_class, retention_days) values (p_tenant, 'chat_messages', 60);
  insert into public.roles (tenant_id, key, name, allowed_scopes) values (p_tenant, 'night_guard', 'Night guard', '{site}') returning id into v_role;
  insert into public.role_permissions (role_id, permission_key) values (v_role, 'alert:read');
  select id into v_staff from public.staff where tenant_id = p_tenant limit 1;
  insert into public.data_requests (tenant_id, request_type, subject_type, subject_staff_id, requested_by)
    values (p_tenant, 'access', 'staff', v_staff, p_user);
  insert into public.storage_purge_queue (tenant_id, bucket, object_key, reason) values (p_tenant, 'clips', p_tenant || '/x.mp4', 'manual');
  insert into public.idempotency_keys (tenant_id, actor_id, key, method, path, request_hash) values (p_tenant, p_user, 'idem-key-' || p_tag, 'POST', '/api/v1/x', 'h');
  insert into public.push_subscriptions (tenant_id, user_id, platform, token, locale)
    values (p_tenant, p_user, 'expo', 'ExponentPushToken[' || p_tag || '-fixture-token]', 'ta');
  insert into public.token_revocations (jti, user_id, expires_at) values ('jti-' || p_tag, p_user, now() + interval '1 hour');
  insert into storage.objects (bucket_id, name) values
    ('clips', p_tenant || '/' || (select id from public.sites where tenant_id = p_tenant order by code limit 1) || '/cam/2026/12/01/c.mp4'),
    ('snapshots', p_tenant || '/' || (select id from public.sites where tenant_id = p_tenant order by code limit 1) || '/cam/2026/12/01/s.jpg'),
    ('evidence', p_tenant || '/consents/staff/form.pdf'),
    ('exports', p_tenant || '/reports/weekly.pdf'),
    ('imports', p_tenant || '/int/bills.csv'),
    ('avatars', p_tenant || '/' || p_user || '/avatar.png');
end $$;

do $$
declare
  A uuid := 'aaaaaaaa-0000-0000-0000-000000000001'; B uuid := 'bbbbbbbb-0000-0000-0000-000000000001';
  A1 uuid := 'aaaaaaaa-0000-0000-0001-000000000001'; A2 uuid := 'aaaaaaaa-0000-0000-0001-000000000002';
  B1 uuid := 'bbbbbbbb-0000-0000-0001-000000000001'; D uuid := 'dddddddd-0000-0000-0000-000000000001';
begin
  perform tests.create_user('11111111-0000-0000-0000-000000000001', 'owner.a@example.com', '919800000001');
  perform tests.create_user('22222222-0000-0000-0000-000000000001', 'owner.b@example.com', '919800000002');
  perform tests.create_user('33333333-0000-0000-0000-000000000001', 'manager.a1@example.com', '919800000003');
  perform tests.create_user('44444444-0000-0000-0000-000000000001', 'viewer.a@example.com');
  perform tests.create_user('55555555-0000-0000-0000-000000000001', 'super@watchman.example');
  perform tests.create_user('66666666-0000-0000-0000-000000000001', 'dealer.admin@example.com');
  perform tests.create_user('77777777-0000-0000-0000-000000000001', 'auditor.a@example.com');
  perform tests.create_user('88888888-0000-0000-0000-000000000001', 'support@watchman.example');
  perform tests.create_user('99999999-0000-0000-0000-000000000001', 'tech.a2@example.com');
  perform tests.create_user('aaaa0000-0000-0000-0000-00000000000e', 'admin.a@example.com');

  insert into public.dealers (id, name, default_commission_bps) values (D, 'Chennai CCTV Partners', 2000);
  insert into public.tenants (id, slug, name, vertical, status, gstin, state_code) values
    (A, 'lakshmi-jewellers', 'Lakshmi Jewellers', 'jewellery', 'active', '33ABCDE1234F1Z5', '33'),
    (B, 'speed-logistics', 'Speed Logistics', 'logistics', 'active', '29ABCDE1234F1Z5', '29');
  insert into public.dealer_tenants (dealer_id, tenant_id) values (D, A);
  insert into public.sites (id, tenant_id, code, name) values (A1, A, 'A1', 'T Nagar'), (A2, A, 'A2', 'Mylapore'), (B1, B, 'B1', 'Hosur Hub');

  perform tests.grant_role('11111111-0000-0000-0000-000000000001', 'tenant_owner', 'tenant', A);
  perform tests.grant_role('22222222-0000-0000-0000-000000000001', 'tenant_owner', 'tenant', B);
  perform tests.grant_role('33333333-0000-0000-0000-000000000001', 'site_manager', 'site', A1);
  perform tests.grant_role('44444444-0000-0000-0000-000000000001', 'viewer', 'tenant', A);
  perform tests.grant_role('55555555-0000-0000-0000-000000000001', 'super_admin', 'global');
  perform tests.grant_role('66666666-0000-0000-0000-000000000001', 'dealer_admin', 'dealer', D);
  perform tests.grant_role('77777777-0000-0000-0000-000000000001', 'auditor', 'tenant', A);
  perform tests.grant_role('88888888-0000-0000-0000-000000000001', 'support_agent', 'global');
  perform tests.grant_role('99999999-0000-0000-0000-000000000001', 'technician', 'site', A2);
  perform tests.grant_role('aaaa0000-0000-0000-0000-00000000000e', 'tenant_admin', 'tenant', A);

  perform tests.populate_site(A, A1, '11111111-0000-0000-0000-000000000001', 'a1');
  perform tests.populate_site(A, A2, '11111111-0000-0000-0000-000000000001', 'a2');
  perform tests.populate_site(B, B1, '22222222-0000-0000-0000-000000000001', 'b1');
  perform tests.populate_tenant(A, '11111111-0000-0000-0000-000000000001', 'ta');
  perform tests.populate_tenant(B, '22222222-0000-0000-0000-000000000001', 'tb');
end $$;
