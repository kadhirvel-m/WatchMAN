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

-- UI v2 / backlog tables (migration 0022): one row per site / tenant in every new tenant table.
create or replace function tests.populate_backlog(p_tenant uuid, p_site uuid, p_user uuid, p_tag text) returns void
language plpgsql as $$
declare
  v_cam uuid; v_rec uuid; v_zone uuid; v_alert uuid; v_pack uuid; v_staff uuid; v_sub uuid; v_inv uuid; v_inc uuid;
  v_out uuid; v_ship uuid; v_entry uuid; v_thread uuid; v_vs uuid; v_ts timestamptz := now() - interval '3 hours';
  v_vec extensions.vector := (select array_agg(case when i = 1 then 1.0 else 0.0 end)::real[] from generate_series(1,256) i)::extensions.vector;
begin
  select id, recorder_id into v_cam, v_rec from public.cameras where tenant_id = p_tenant and site_id = p_site limit 1;
  select id into v_zone from public.zones where tenant_id = p_tenant and site_id = p_site limit 1;
  select id into v_alert from public.alerts where tenant_id = p_tenant and site_id = p_site limit 1;
  select id into v_pack from public.evidence_packs where tenant_id = p_tenant and site_id = p_site limit 1;
  select id into v_staff from public.staff where tenant_id = p_tenant and site_id = p_site limit 1;
  select id into v_inc from public.incidents where tenant_id = p_tenant and site_id = p_site limit 1;
  select id into v_vs from public.vehicles_seen where tenant_id = p_tenant and site_id = p_site limit 1;

  insert into public.site_configs (tenant_id, site_id, kind, config) values (p_tenant, p_site, 'escrow', '{"enabled":true,"buffer_hours":24}');
  insert into public.media_sessions (tenant_id, site_id, camera_id, kind, mode, user_id, expires_at) values (p_tenant, p_site, v_cam, 'live', 'hls', p_user, now() + interval '5 minutes');
  insert into public.rule_test_jobs (tenant_id, site_id, camera_id, rule_id, created_by) values (p_tenant, p_site, v_cam, 'jewellery.security.after_hours_intrusion', p_user);
  insert into public.face_enrolment_jobs (tenant_id, site_id, staff_id, accepted, created_by) values (p_tenant, p_site, v_staff, 1, p_user);
  insert into public.escrow_objects (tenant_id, site_id, camera_id, kind, trigger, alert_id, started_at, bytes, sha256, storage_key, object_lock_until)
    values (p_tenant, p_site, v_cam, 'keyframe', 'armed_buffer', v_alert, v_ts, 2048, repeat('b', 64), p_tenant || '/' || p_site || '/escrow/' || p_tag || '.jpg', now() + interval '30 days');
  insert into public.recorder_health (recorder_id, tenant_id, site_id, status, report, polled_at) values (v_rec, p_tenant, p_site, 'ok', '{"disks":[]}', now());
  insert into public.suppression_rules (tenant_id, site_id, camera_id, rule_id, classes, region, created_by)
    values (p_tenant, p_site, v_cam, 'jewellery.security.after_hours_intrusion', '{person}', '[0.1,0.1,0.3,0.4]', p_user);
  insert into public.alert_snoozes (tenant_id, site_id, camera_id, scope, set_by, expires_at) values (p_tenant, p_site, v_cam, 'camera', p_user, now() + interval '1 hour');
  insert into public.alert_threads (tenant_id, site_id, severity, title, rule_family, first_alert_at, last_alert_at)
    values (p_tenant, p_site, 'critical', '{"en":"Intrusion"}', 'jewellery.security', v_ts, v_ts) returning id into v_thread;
  update public.alerts set thread_id = v_thread where id = v_alert;
  insert into public.checklist_runs (tenant_id, site_id, kind, status, shutter_state) values (p_tenant, p_site, 'closing', 'passed', 'closed');
  insert into public.evidence_certificates (tenant_id, site_id, evidence_pack_id, variant, signer_name, storage_key, sha256, created_by)
    values (p_tenant, p_site, v_pack, 'court_bsa63', 'Owner ' || p_tag, p_tenant || '/certificates/' || p_tag || '.pdf', repeat('c', 64), p_user);
  insert into public.periodic_certificates (tenant_id, site_id, kind, period, status) values (p_tenant, p_site, 'monthly_insurer', '2026-11', 'ready');
  insert into public.privacy_intake_codes (tenant_id, site_id, code) values (p_tenant, p_site, 'intake-' || p_tag || '-0001');
  insert into public.camera_privacy (camera_id, tenant_id, site_id, masks) values (v_cam, p_tenant, p_site, '[{"id":"m1","polygon":[[0,0],[0.2,0],[0.2,0.2]]}]');
  insert into public.emergency_drills (tenant_id, site_id, created_by) values (p_tenant, p_site, p_user);
  insert into public.deterrence_outputs (tenant_id, site_id, name, kind, recorder_id, channel) values (p_tenant, p_site, 'Siren ' || p_tag, 'dvr_alarm_out', v_rec, 1) returning id into v_out;
  insert into public.deterrence_triggers (tenant_id, site_id, output_id, status, triggered_by) values (p_tenant, p_site, v_out, 'sent', p_user);
  insert into public.synopsis_reels (tenant_id, site_id, night, armed_from, armed_to, status, summary) values (p_tenant, p_site, current_date - 1, v_ts - interval '8 hours', v_ts, 'ready', '{"en":"Quiet night"}');
  insert into public.appearance_embeddings (tenant_id, site_id, camera_id, kind, track_id, at, embedding) values (p_tenant, p_site, v_cam, 'person', 'trk-' || p_tag, v_ts, v_vec);
  insert into public.billing_exceptions (tenant_id, site_id, rule_key, bill_no, bill_at, amount_paise, camera_id) values (p_tenant, p_site, 'void', 'B-' || p_tag, v_ts, 12000, v_cam);
  insert into public.camera_quality (tenant_id, site_id, camera_id, score, status, checked_at) values (p_tenant, p_site, v_cam, 81, 'good', now());
  insert into public.bandwidth_usage (tenant_id, site_id, day, bytes) values (p_tenant, p_site, current_date, 123456789);
  insert into public.patrol_rounds (tenant_id, site_id, night, armed_from) values (p_tenant, p_site, current_date - 1, v_ts - interval '8 hours');
  insert into public.shipments (tenant_id, site_id, lr_number, dock, direction, started_at) values (p_tenant, p_site, 'LR-' || p_tag, 'D1', 'load', v_ts) returning id into v_ship;
  insert into public.shipment_shares (tenant_id, site_id, shipment_id, contact_name, channel, token_hash, expires_at)
    values (p_tenant, p_site, v_ship, 'Client ' || p_tag, 'link', encode(extensions.digest('share-' || p_tag, 'sha256'), 'hex'), now() + interval '1 day');
  insert into public.dock_assignments (tenant_id, site_id, dock_key, shipment_id, lr_number) values (p_tenant, p_site, 'D1', v_ship, 'LR-' || p_tag);
  insert into public.packing_clips (tenant_id, site_id, camera_id, station_id, station_name, order_id, scanned_at, clip_from, clip_to)
    values (p_tenant, p_site, v_cam, 'P1', 'Pack 1', 'ORD-' || p_tag, v_ts, v_ts - interval '10 seconds', v_ts + interval '60 seconds');
  insert into public.weighbridge_tickets (tenant_id, site_id, ticket_no, plate, weighed_at, vehicle_seen_id, match) values (p_tenant, p_site, 'W-' || p_tag, 'TN01AB1234', v_ts, v_vs, 'matched');
  insert into public.zone_metrics (tenant_id, site_id, zone_id, kind, bucket_start, max_count, avg_count) values (p_tenant, p_site, v_zone, 'queue', date_trunc('hour', v_ts), 4, 2.5);
  insert into public.camera_heatmaps (tenant_id, site_id, camera_id, window_start, window_end) values (p_tenant, p_site, v_cam, date_trunc('hour', v_ts), date_trunc('hour', v_ts) + interval '1 hour');
  insert into public.placement_scores (tenant_id, site_id, camera_id, pack, result) values (p_tenant, p_site, v_cam, 'jewellery.security', 'pass');
  insert into public.watchlist_entries (tenant_id, incident_id, label, reason, expires_at, created_by) values (p_tenant, v_inc, 'Suspect ' || p_tag, 'Shoplifting case', now() + interval '30 days', p_user) returning id into v_entry;
  insert into public.watchlist_matches (tenant_id, site_id, entry_id, camera_id, at, score) values (p_tenant, p_site, v_entry, v_cam, v_ts, 0.91);
  insert into public.operator_queue_items (tenant_id, site_id, alert_id, severity, sla_due_at) values (p_tenant, p_site, v_alert, 'critical', now() + interval '2 minutes');
  insert into public.access_events (tenant_id, site_id, source, vendor, kind, at, camera_id) values (p_tenant, p_site, 'access_control', 'zkteco', 'door_open', v_ts, v_cam);
  insert into public.edge_boxes (tenant_id, site_id, serial, model) values (p_tenant, p_site, 'EB-' || p_tag || '-0001', 'wm-edge-1');
  insert into public.duty_check_configs (tenant_id, site_id, kind) values (p_tenant, p_site, 'watchman');
  insert into public.duty_check_runs (tenant_id, site_id, kind, slot_at, due_at) values (p_tenant, p_site, 'watchman', date_trunc('hour', v_ts), date_trunc('hour', v_ts) + interval '10 minutes');
  insert into public.inventory_items (tenant_id, site_id, sku, name, kind, status, serial) values (p_tenant, p_site, 'WM-CONN-1', 'Connector', 'connector', 'installed', 'SN-' || p_tag);
  if p_tag in ('a1','b1') then
    select id into v_sub from public.subscriptions where tenant_id = p_tenant limit 1;
    select id into v_inv from public.invoices where tenant_id = p_tenant limit 1;
    insert into public.tenant_configs (tenant_id, kind, config) values (p_tenant, 'emergency', '{"silent_mode":true}');
    insert into public.plan_change_requests (tenant_id, subscription_id, current_plan_id, plan_id, effective, effective_at, requested_by)
      values (p_tenant, v_sub, (select plan_id from public.subscriptions where id = v_sub), (select plan_id from public.subscriptions where id = v_sub), 'next_cycle', now() + interval '1 month', p_user);
    insert into public.payment_links (tenant_id, invoice_id, link_id, url, amount_paise, expires_at, created_by)
      values (p_tenant, v_inv, 'plink_' || p_tag, 'https://rzp.io/i/' || p_tag, 353882, now() + interval '7 days', p_user);
    insert into public.deterrence_messages (tenant_id, name, language, duration_s, audio_key) values (p_tenant, jsonb_build_object('en', 'Custom ' || p_tag), 'en', 5, p_tenant || '/deterrence/custom.mp3');
    insert into public.live_shares (tenant_id, camera_ids, token_hash, expires_at, created_by) values (p_tenant, array[v_cam], encode(extensions.digest('live-' || p_tag, 'sha256'), 'hex'), now() + interval '30 minutes', p_user);
    insert into public.crime_alerts (tenant_id, author_id, title, body) values (p_tenant, p_user, 'Theft ' || p_tag || ' alert', 'Two men on a bike snatched a chain');
    insert into public.assistant_pending_actions (tenant_id, user_id, token, payload, expires_at) values (p_tenant, p_user, 'tok-' || p_tag, '{}', now() + interval '5 minutes');
    insert into public.prompt_rule_vlm_spend (tenant_id, day, paise, calls) values (p_tenant, current_date, 120, 3);
    insert into public.invitations (tenant_id, site_id, user_id, role_key, scope_type, invited_by, token_hash, expires_at)
      values (p_tenant, p_site, p_user, 'viewer', 'site', p_user, encode(extensions.digest('invite-' || p_tag, 'sha256'), 'hex'), now() + interval '7 days');
  end if;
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
  perform tests.populate_backlog(A, A1, '11111111-0000-0000-0000-000000000001', 'a1');
  perform tests.populate_backlog(B, B1, '22222222-0000-0000-0000-000000000001', 'b1');
  insert into public.user_sessions (session_id, user_id, aal) values ('sess-owner-a-0001', '11111111-0000-0000-0000-000000000001', 'aal2'), ('sess-owner-b-0001', '22222222-0000-0000-0000-000000000001', 'aal1');
  insert into public.status_incidents (title, status) values ('{"en":"Delayed WhatsApp delivery"}', 'monitoring');
  insert into public.model_versions (id, task, name, version, stage) values ('detector-general:1.4.0', 'detector', 'detector-general', '1.4.0', 'ga');
end $$;
