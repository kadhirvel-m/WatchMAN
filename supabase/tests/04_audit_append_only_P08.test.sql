-- P08 immutable audit log + evidence integrity (clip sha256, sealed packs)
begin;
select plan(13);

insert into public.audit_logs (tenant_id, actor_type, action, resource_type, resource_id, details)
values ('aaaaaaaa-0000-0000-0000-000000000001', 'service', 'clip.viewed', 'clips', 'x', '{"via":"web"}');
select ok((select row_hash ~ '^[0-9a-f]{64}$' from public.audit_logs where action = 'clip.viewed'), 'audit rows get a sha256 content hash');

select throws_ok($$update public.audit_logs set action = 'tampered.x' where action = 'clip.viewed'$$, '42501', null, 'P08 UPDATE blocked even for owner');
select throws_ok($$delete from public.audit_logs where action = 'clip.viewed'$$, '42501', null, 'P08 DELETE blocked even for owner');
select throws_ok($$truncate public.audit_logs$$, '42501', null, 'P08 TRUNCATE blocked');

select tests.as_service();
select throws_ok($$delete from public.audit_logs where action = 'clip.viewed'$$, '42501', null, 'P08 DELETE blocked for service_role');
select lives_ok($$insert into public.audit_logs (actor_type, action, resource_type) values ('service', 'svc.wrote', 'x')$$, 'service_role can append');
select throws_ok($$select set_config('wm.partition_maintenance', 'on', true); update public.audit_logs set action = 'x.y' where action = 'svc.wrote'$$,
                 '42501', null, 'maintenance flag does not unlock mutation for service_role');
select tests.as_postgres();

select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select throws_ok($$insert into public.audit_logs (actor_type, action, resource_type) values ('user', 'forged.entry', 'x')$$, '42501', null, 'end users cannot write audit rows directly');
select tests.as_postgres();

-- clip hash immutability
select throws_ok($$update public.clips set sha256 = repeat('b', 64) where sha256 is not null$$, '23000', null, 'P08 clip sha256 immutable');
select throws_ok($$update public.clips set storage_key = storage_key || '.x' where status = 'ok'$$, '23000', null, 'P08 clip storage_key immutable');
select throws_ok($$update public.clips set status = 'ok', sha256 = null where sha256 is null and status = 'requested';
                   insert into public.clips (tenant_id, site_id, camera_id, from_ts, to_ts, reason, status)
                   select tenant_id, site_id, id, now(), now() + interval '5 s', 'manual', 'ok' from public.cameras limit 1$$,
                 '23514', null, 'ready clip requires storage key + sha256');

-- sealed evidence packs are immutable
update public.evidence_packs set status = 'sealed', manifest_sha256 = repeat('c', 64), signature = 'hmac-sha256:' || repeat('d', 64), sealed_at = now(), signing_key_id = 'k1'
 where title = 'Pack a1';
select throws_ok($$update public.evidence_packs set clip_ids = '{}' where title = 'Pack a1'$$, '23000', null, 'P08 sealed evidence pack immutable');
select ok(exists (select 1 from public.audit_logs where resource_type = 'evidence_packs' and action = 'evidence_packs.update'), 'evidence pack changes audited');

select * from finish();
rollback;
