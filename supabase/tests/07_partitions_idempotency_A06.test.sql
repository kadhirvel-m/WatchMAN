-- Partition routing, default-partition rescue, idempotent event upsert (A06)
begin;
select plan(9);

create temp table cam as select tenant_id, site_id, id from public.cameras limit 1;

insert into public.events (id, tenant_id, site_id, camera_id, rule_id, pack, severity, started_at, detected_at)
select '01937000-0000-7000-8000-000000000001', tenant_id, site_id, id, 'jewellery.counter.tray_out_too_long', 'jewellery.counter', 'medium',
       date_trunc('month', now()) + interval '3 days', now() from cam;
select is((select tableoid::regclass::text from public.events where id = '01937000-0000-7000-8000-000000000001'),
          'events_p' || to_char(now(), 'YYYYMM'), 'event routed to its monthly partition');

-- A06: NATS redelivery => same (id, started_at) upsert, no duplicate
insert into public.events (id, tenant_id, site_id, camera_id, rule_id, pack, severity, started_at, detected_at, ended_at)
select '01937000-0000-7000-8000-000000000001', tenant_id, site_id, id, 'jewellery.counter.tray_out_too_long', 'jewellery.counter', 'medium',
       date_trunc('month', now()) + interval '3 days', now(), date_trunc('month', now()) + interval '3 days 10 minutes' from cam
on conflict (id, started_at) do update set ended_at = excluded.ended_at;
select is((select count(*) from public.events where id = '01937000-0000-7000-8000-000000000001'), 1::bigint, 'A06 redelivered event upserted idempotently');
select ok((select ended_at is not null from public.events where id = '01937000-0000-7000-8000-000000000001'), 'A06 upsert updated ended_at');

select throws_ok($$insert into public.events (tenant_id, site_id, camera_id, rule_id, pack, severity, started_at, detected_at)
                   select tenant_id, site_id, id, 'jewellery.counter.tray_out_too_long', 'jewellery.counter', 'medium', '2001-01-01', now() from cam$$,
                 '23514', null, 'events outside pre-created partitions fail loudly (no silent default partition)');

-- audit_logs: far-future row lands in default, then gets moved when its partition is created
insert into public.audit_logs (occurred_at, actor_type, action, resource_type) values (now() + interval '20 months', 'system', 'future.probe', 'x');
select is((select tableoid::regclass::text from public.audit_logs where action = 'future.probe'), 'audit_logs_default', 'out-of-range audit row parked in default partition');
select ok(wm.ensure_monthly_partitions('public.audit_logs'::regclass, 0, 21) > 0, 'ensure_monthly_partitions creates missing months');
select is((select tableoid::regclass::text from public.audit_logs where action = 'future.probe'),
          'audit_logs_p' || to_char(now() + interval '20 months', 'YYYYMM'), 'parked row moved into its new partition');
select ok((select relrowsecurity from pg_class where relname = 'audit_logs_p' || to_char(now() + interval '20 months', 'YYYYMM')), 'new partition has RLS enabled');
select ok(wm.maintain_partitions() ? 'events_created', 'maintain_partitions runs');

select * from finish();
rollback;
