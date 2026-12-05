-- Migration 20261204000200 (contract v1.2 alignment): per-shard bandwidth usage,
-- one active dock assignment per dock, new check constraints, and the tables the
-- v1.2 consumers write staying tenant-isolated and service-only.
begin;
select plan(14);

create temp table ids as select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as a, 'bbbbbbbb-0000-0000-0000-000000000001'::uuid as b,
  'aaaaaaaa-0000-0000-0001-000000000001'::uuid as a1, 'bbbbbbbb-0000-0000-0001-000000000001'::uuid as b1,
  '11111111-0000-0000-0000-000000000001'::uuid as owner_a, '22222222-0000-0000-0000-000000000001'::uuid as owner_b;
grant select on ids to public;

-- 1. bandwidth usage: one row per (site, day, shard); two shards may report the same day
select tests.as_service();
select lives_ok(format($$insert into public.bandwidth_usage (tenant_id, site_id, day, shard, bytes) values
  (%L, %L, date '2026-12-01', 0, 100), (%L, %L, date '2026-12-01', 1, 50)$$,
  (select a from ids), (select a1 from ids), (select a from ids), (select a1 from ids)), 'two stream-gateway shards report the same site-day');
select throws_ok(format($$insert into public.bandwidth_usage (tenant_id, site_id, day, shard, bytes) values (%L, %L, date '2026-12-01', 0, 1)$$,
  (select a from ids), (select a1 from ids)), '23505', null, 'a shard reports a site-day once (upsert target)');
select is(tests.exec_count(format($$insert into public.bandwidth_usage (tenant_id, site_id, day, shard, bytes) values (%L, %L, date '2026-12-01', 0, 400)
  on conflict (tenant_id, site_id, day, shard) do update set bytes = excluded.bytes returning id$$, (select a from ids), (select a1 from ids))), 1::bigint,
  'per-shard upsert on (tenant_id, site_id, day, shard) works');
select throws_ok(format($$insert into public.bandwidth_usage (tenant_id, site_id, day, shard) values (%L, %L, date '2026-12-02', 256)$$,
  (select a from ids), (select a1 from ids)), '23514', null, 'shard index is bounded');
select lives_ok(format($$insert into public.bandwidth_usage (tenant_id, site_id, day, shard, bytes) values (%L, %L, date '2026-12-01', 0, 999)$$,
  (select b from ids), (select b1 from ids)), 'tenant B usage row (for isolation checks)');

-- 2. clients cannot write usage; tenants only see their own
select tests.authenticate_as((select owner_a from ids));
select is(tests.count_where('bandwidth_usage', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot see tenant B bandwidth usage');
select is(tests.count_where('bandwidth_usage', format('tenant_id = %L and day = %L', (select a from ids), '2026-12-01')), 2::bigint, 'owner A sees both shard rows of own site');
select throws_ok(format($$insert into public.bandwidth_usage (tenant_id, site_id, day, shard) values (%L, %L, date '2026-12-03', 0)$$,
  (select a from ids), (select a1 from ids)), '42501', null, 'clients cannot forge bandwidth usage (service-only)');
select tests.authenticate_as((select owner_b from ids));
select is(tests.exec_count(format($$update public.bandwidth_usage set bytes = 0 where tenant_id = %L returning id$$, (select a from ids))), 0::bigint,
  'owner B cannot touch tenant A usage');

-- 3. docks: one active assignment per dock; released assignments do not block
select tests.as_service();
select lives_ok(format($$insert into public.dock_assignments (tenant_id, site_id, dock_key, lr_number) values (%L, %L, 'D-1', 'LR1')$$,
  (select a from ids), (select a1 from ids)), 'assign dock D-1');
select throws_ok(format($$insert into public.dock_assignments (tenant_id, site_id, dock_key, lr_number) values (%L, %L, 'D-1', 'LR2')$$,
  (select a from ids), (select a1 from ids)), '23505', null, 'a dock has one active assignment');
update public.dock_assignments set active = false, released_at = now() where site_id = (select a1 from ids) and dock_key = 'D-1';
select lives_ok(format($$insert into public.dock_assignments (tenant_id, site_id, dock_key, lr_number) values (%L, %L, 'D-1', 'LR2')$$,
  (select a from ids), (select a1 from ids)), 'a released dock can be reassigned');

-- 4. new check constraints
select throws_ok(format($$update public.cameras set day_night = 'dusk' where site_id = %L$$, (select a1 from ids)), '23514', null, 'camera day_night is an enum');
select throws_ok(format($$update public.sites set armed_reason = repeat('x', 201) where id = %L$$, (select a1 from ids)), '23514', null, 'armed_reason is bounded');

select * from finish();
rollback;
