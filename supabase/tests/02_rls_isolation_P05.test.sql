-- P05 cross-tenant data leak attempts: RLS on every tenant table, read + write,
-- tenant vs tenant, site vs site, dealer, anon, storage, RPC.
begin;
select plan((select count(*)::int from tests.tenant_tables()) * 5 + 22);

create temp table ids as select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as a, 'bbbbbbbb-0000-0000-0000-000000000001'::uuid as b,
  'aaaaaaaa-0000-0000-0001-000000000001'::uuid as a1, 'aaaaaaaa-0000-0000-0001-000000000002'::uuid as a2,
  'bbbbbbbb-0000-0000-0001-000000000001'::uuid as b1,
  '11111111-0000-0000-0000-000000000001'::uuid as owner_a, '22222222-0000-0000-0000-000000000001'::uuid as owner_b,
  '33333333-0000-0000-0000-000000000001'::uuid as mgr_a1, '66666666-0000-0000-0000-000000000001'::uuid as dealer;
grant select on ids to public;

-- fixture coverage: tenant B has rows in every tenant table (commissions only exist for dealer-linked tenants)
select ok(tests.count_where(t, format('tenant_id = %L', (select b from ids))) > 0 or t in ('commissions','dealer_tenants'),
          'fixture: tenant B has data in ' || t) from tests.tenant_tables() t;

create temp table v_ab as select * from tests.visible_by_tenant((select owner_a from ids), (select b from ids));
create temp table v_aa as select * from tests.visible_by_tenant((select owner_a from ids), (select a from ids));
create temp table v_ba as select * from tests.visible_by_tenant((select owner_b from ids), (select a from ids));
create temp table v_anon as select * from tests.visible_by_tenant(null, (select a from ids));
create temp table d_ab as select * from tests.delete_attempt((select owner_a from ids), (select b from ids));

select is(coalesce(n, 0), 0::bigint, 'P05 owner A sees 0 rows of tenant B in ' || tbl) from v_ab;
select is(coalesce(n, 0), 0::bigint, 'P05 owner B sees 0 rows of tenant A in ' || tbl) from v_ba;
select is(coalesce(n, 0), 0::bigint, 'P05 anon sees 0 rows of tenant A in ' || tbl) from v_anon;
select is(n, 0::bigint, 'P05 owner A cannot delete tenant B rows in ' || tbl) from d_ab;

select is((select string_agg(tbl, ',') from v_aa where coalesce(n, 0) = 0
            and tbl not in ('commissions','storage_purge_queue','idempotency_keys','assistant_pending_actions')), null,
          'owner A sees own data in every tenant table (except service-only / dealer-only)');

-- site-level isolation inside a tenant
select tests.authenticate_as((select mgr_a1 from ids));
select is(tests.count_where('events', format('site_id = %L', (select a2 from ids))), 0::bigint, 'site manager A1 cannot see A2 events');
select ok(tests.count_where('events', format('site_id = %L', (select a1 from ids))) > 0, 'site manager A1 sees A1 events');
select is(tests.count_where('cameras', format('site_id = %L', (select a2 from ids))), 0::bigint, 'site manager A1 cannot see A2 cameras');
select is(tests.count_where('alert_recipients', format('alert_id in (select id from public.alerts where site_id = %L)', (select a2 from ids))), 0::bigint,
          'site manager A1 cannot see A2 alert recipients (child inherits parent)');
select ok(tests.count_where('schedules', 'site_id is null') = 0 and tests.count_where('tenants', 'true') = 1, 'site manager reads own tenant row');
select is(tests.count_where('sites', 'true'), 1::bigint, 'site manager sees only its site');
select is(tests.exec_count($$update public.zones set name = 'x' where site_id = 'aaaaaaaa-0000-0000-0001-000000000002' returning 1$$), 0::bigint,
  'site manager update on A2 zones affects nothing');
select tests.as_postgres();

-- explicit cross-tenant writes
select tests.authenticate_as((select owner_a from ids));
select throws_ok($$insert into public.sites (tenant_id, code, name) values ('bbbbbbbb-0000-0000-0000-000000000001', 'X9', 'evil')$$,
                 '42501', null, 'owner A cannot create a site in tenant B');
select throws_ok($$insert into public.zones (tenant_id, site_id, camera_id, name, kind, polygon)
                   select 'aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0001-000000000001', id, 'z', 'custom', '[[0,0],[1,0],[1,1]]'
                     from public.cameras limit 1$$,
                 '23503', null, 'composite FK blocks pointing tenant A rows at a tenant B site');
select is(tests.count_where('tenants', format('id = %L', (select b from ids))), 0::bigint, 'owner A cannot read tenant B row');
select is((select count(*) from public.search_events((select b from ids),
            (select array_agg(case when i = 1 then 1.0 else 0.0 end)::real[] from generate_series(1,768) i)::extensions.vector, 10)),
          0::bigint, 'search_events for tenant B returns nothing to owner A');
select is((select count(*) from storage.objects where name like (select b from ids)::text || '/%'), 0::bigint, 'owner A sees no tenant B storage objects');
select ok((select count(*) from storage.objects where name like (select a from ids)::text || '/%') >= 5, 'owner A sees own storage objects');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('imports', 'bbbbbbbb-0000-0000-0000-000000000001/int/evil.csv')$$,
                 '42501', null, 'owner A cannot upload into tenant B prefix');
select tests.as_postgres();

select tests.authenticate_as((select owner_b from ids));
select is((select count(*) from public.alert_acks), (select count(*) from public.alert_acks a join public.alerts al on al.id = a.alert_id
             where al.tenant_id = 'bbbbbbbb-0000-0000-0000-000000000001'), 'owner B only sees B acks');
select throws_ok(format($$insert into public.alert_acks (alert_id, tenant_id, user_id, action, via) values (%L, %L, %L, 'false_alarm', 'web')$$,
                 (select id from public.alerts where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' limit 1),
                 'aaaaaaaa-0000-0000-0000-000000000001', (select owner_b from ids)),
                 '42501', null, 'owner B cannot acknowledge tenant A alert');
select tests.as_postgres();

-- storage: site-scoped clip access
select tests.authenticate_as((select mgr_a1 from ids));
select is((select count(*) from storage.objects where bucket_id = 'clips'), 1::bigint, 'site manager A1 reads A1 clip objects only');
select tests.as_postgres();

-- dealer: sees linked tenant structure, never video data
select tests.authenticate_as((select dealer from ids));
select is(tests.count_where('sites', 'true'), 2::bigint, 'dealer admin sees sites of linked tenant A only');
select is(tests.count_where('events', 'true'), 0::bigint, 'dealer admin cannot see events (no video access)');
select is(tests.count_where('clips', 'true'), 0::bigint, 'dealer admin cannot see clips');
select ok(tests.count_where('commissions', 'true') > 0, 'dealer admin sees own commissions');
select tests.as_postgres();

select * from finish();
rollback;
