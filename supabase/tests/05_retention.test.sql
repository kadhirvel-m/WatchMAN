-- DPDP retention: wm.apply_retention() deletes / anonymises past retention,
-- respects legal hold flags, legal_holds, sealed evidence and subscription tier.
begin;
select plan(14);

-- tenant A has jewellery_pro + 90d add-on? retention tier comes from subscriptions.retention_days
update public.subscriptions set retention_days = 90 where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001';
select is(wm.retention_days('aaaaaaaa-0000-0000-0000-000000000001', 'events'), 90, 'subscription tier drives event retention (90d)');
select is(wm.retention_days('bbbbbbbb-0000-0000-0000-000000000001', 'events'), 30, 'default 30d tier');
select is(wm.retention_days('aaaaaaaa-0000-0000-0000-000000000001', 'chat_messages'), 60, 'tenant retention policy overrides default');

-- craft old data (45 days: past B''s 30d, within A''s 90d)
create temp table old_ev as
select wm.uuid_v7() as id, c.tenant_id, c.site_id, c.id as camera_id, now() - interval '45 days' - make_interval(mins => g) as ts
  from public.cameras c cross join generate_series(1, 2) g;
insert into public.events (id, tenant_id, site_id, camera_id, rule_id, pack, severity, started_at, detected_at, snapshot_key)
select id, tenant_id, site_id, camera_id, 'platform.health.camera_tamper', 'platform.health', 'high', ts, ts, tenant_id || '/old/' || id || '.jpg' from old_ev;
insert into public.clips (tenant_id, site_id, camera_id, event_id, event_started_at, from_ts, to_ts, reason, status, storage_key, sha256, created_at)
select tenant_id, site_id, camera_id, id, ts, ts, ts + interval '20 s', 'event', 'ok', tenant_id || '/old/' || id || '.mp4', repeat('d', 64), ts from old_ev;
-- a B event on legal hold flag, and a B event covered by a legal_holds row
create temp table held as select id from old_ev where tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001' limit 1;
update public.events set legal_hold = true where id in (select id from held);
insert into public.events (id, tenant_id, site_id, camera_id, rule_id, pack, severity, started_at, detected_at)
select '01900000-0000-7000-8000-00000000c0de', tenant_id, site_id, camera_id, 'platform.health.camera_tamper', 'platform.health', 'high', ts, ts
  from old_ev where tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001' limit 1;
insert into public.legal_holds (tenant_id, scope, record_ids, reason) values ('bbbbbbbb-0000-0000-0000-000000000001', 'records', array['01900000-0000-7000-8000-00000000c0de'::uuid], 'insurance claim 42');
-- old chat message for A (60d policy) and an expired consent
insert into public.chat_messages (tenant_id, conversation_id, role, content, created_at)
select tenant_id, id, 'user', 'old secret text', now() - interval '61 days' from public.conversations where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' limit 1;
update public.staff_consents set expires_at = now() - interval '1 minute' where tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001';

create temp table run as select * from wm.apply_retention();

select is((select count(*) from public.events e join old_ev o on o.id = e.id where o.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001'), 1::bigint,
          'B: expired events deleted except the legal_hold-flagged one');
select ok(exists (select 1 from public.events where id = '01900000-0000-7000-8000-00000000c0de'), 'B: event covered by legal_holds row retained');
select is((select count(*) from public.events e join old_ev o on o.id = e.id where o.tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'),
          (select count(*) from old_ev where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'), 'A (90d tier): 45-day-old events kept');
select ok((select bool_and(status = 'purged' and purged_at is not null) from public.clips c join old_ev o on c.storage_key = o.tenant_id || '/old/' || o.id || '.mp4'
            where o.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001'), 'B: expired clips marked purged');
select ok(exists (select 1 from public.storage_purge_queue where bucket = 'clips' and reason = 'retention')
          and exists (select 1 from public.storage_purge_queue where bucket = 'snapshots' and reason = 'retention'), 'storage objects queued for purge (clips + snapshots)');
select ok((select bool_and(content is null and redacted_at is not null) from public.chat_messages where created_at < now() - interval '60 days'), 'A: chat older than 60d anonymised');
select is((select count(*) from public.staff_face_templates where tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001'), 0::bigint, 'expired face consent => templates deleted (P10)');
select ok(exists (select 1 from run where data_class = 'events') and exists (select 1 from public.retention_runs where finished_at is not null), 'run summary recorded');
select ok(exists (select 1 from public.audit_logs where action = 'retention.applied'), 'retention run audited');
select is((select count(*) from wm.apply_retention() where data_class in ('events','clips')), 0::bigint, 'apply_retention is idempotent');

select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select throws_ok($$select * from wm.apply_retention()$$, '42501', null, 'tenant users cannot run retention');
select tests.as_postgres();

select * from finish();
rollback;
