-- Migration 0022 (UI v2 + backlog): cross-tenant / cross-site attempts on the new
-- tables, self-only sessions, staff-only registry, per-kind tenant config
-- permissions, service-only pipeline writes, safety constraints and the
-- appearance search RPC under RLS.
begin;
select plan(34);

create temp table ids as select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as a, 'bbbbbbbb-0000-0000-0000-000000000001'::uuid as b,
  'aaaaaaaa-0000-0000-0001-000000000001'::uuid as a1, 'aaaaaaaa-0000-0000-0001-000000000002'::uuid as a2,
  'bbbbbbbb-0000-0000-0001-000000000001'::uuid as b1,
  '11111111-0000-0000-0000-000000000001'::uuid as owner_a, '22222222-0000-0000-0000-000000000001'::uuid as owner_b,
  '33333333-0000-0000-0000-000000000001'::uuid as mgr_a1, '44444444-0000-0000-0000-000000000001'::uuid as viewer_a,
  '55555555-0000-0000-0000-000000000001'::uuid as super, '66666666-0000-0000-0000-000000000001'::uuid as dealer;
grant select on ids to public;

-- give A2 rows so site isolation is observable (as postgres)
select tests.populate_backlog((select a from ids), (select a2 from ids), (select owner_a from ids), 'a2');

-- 1. owner A vs tenant B on the sensitive new tables
select tests.authenticate_as((select owner_a from ids));
select is(tests.count_where('live_shares', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot see tenant B live share links');
select is(tests.count_where('shipment_shares', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot see tenant B proof shares');
select is(tests.count_where('crime_alerts', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot read tenant B crime alerts directly (feed is gateway-masked)');
select is(tests.count_where('appearance_embeddings', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot see tenant B appearance embeddings');
select is(tests.count_where('escrow_objects', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot see tenant B escrow objects');
select is(tests.count_where('tenant_configs', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot see tenant B tenant configs');
select is(tests.count_where('suppression_rules', format('tenant_id = %L', (select b from ids))), 0::bigint, 'owner A cannot see tenant B suppressions');
select ok(tests.count_where('live_shares', format('tenant_id = %L', (select a from ids))) > 0, 'owner A sees own live share links');
select ok(tests.count_where('tenant_configs', format('tenant_id = %L', (select a from ids))) > 0, 'owner A sees own emergency config');

-- 2. writes: pipeline tables are service-only; config docs need the write permission in the right tenant
select throws_ok(format($$insert into public.escrow_objects (tenant_id, site_id, camera_id, kind, trigger, started_at, sha256, storage_key, object_lock_until)
  select %L, %L, id, 'clip', 'critical_alert', now(), repeat('d', 64), %L || '/x.mp4', now() from public.cameras where site_id = %L limit 1$$,
  (select a from ids), (select a1 from ids), (select a from ids), (select a1 from ids)), '42501', null, 'clients cannot forge escrow objects (service-only)');
select throws_ok(format($$insert into public.site_configs (tenant_id, site_id, kind, config) values (%L, %L, 'patrol', '{}')$$,
  (select b from ids), (select b1 from ids)), '42501', null, 'owner A cannot write a site config into tenant B');
select lives_ok(format($$insert into public.site_configs (tenant_id, site_id, kind, config) values (%L, %L, 'patrol', '{}')$$,
  (select a from ids), (select a1 from ids)), 'owner A writes a site config for an own site');
delete from public.live_shares where tenant_id = (select b from ids);
update public.billing_exceptions set status = 'dismissed' where tenant_id = (select b from ids);
select tests.as_postgres();
select ok((select count(*) from public.live_shares where tenant_id = (select b from ids)) > 0, 'owner A cannot delete tenant B live shares');
select is((select count(*) from public.billing_exceptions where tenant_id = (select b from ids) and status = 'dismissed'), 0::bigint,
          'owner A cannot review tenant B billing exceptions directly');
select tests.authenticate_as((select owner_a from ids));
select throws_ok(format($$insert into public.deterrence_outputs (tenant_id, site_id, name, kind) values (%L, %L, 'x', 'strobe')$$,
  (select b from ids), (select b1 from ids)), '42501', null, 'owner A cannot add a siren to tenant B');

-- 3. appearance search RPC runs as invoker: tenant B id returns nothing to owner A
select is((select count(*) from wm.search_appearance((select b from ids),
            (select array_agg(case when i = 1 then 1.0 else 0.0 end)::real[] from generate_series(1,256) i)::extensions.vector,
            'person', null, null, null, null, 10)), 0::bigint, 'search_appearance with tenant B id returns nothing to owner A (RLS)');
select ok((select count(*) from wm.search_appearance((select a from ids),
            (select array_agg(case when i = 1 then 1.0 else 0.0 end)::real[] from generate_series(1,256) i)::extensions.vector,
            'person', null, null, null, null, 10)) > 0, 'search_appearance finds own tenant tracks');

-- 4. site isolation inside tenant A
select tests.authenticate_as((select mgr_a1 from ids));
select is(tests.count_where('escrow_objects', format('site_id = %L', (select a2 from ids))), 0::bigint, 'site manager A1 cannot see A2 escrow objects');
select ok(tests.count_where('escrow_objects', format('site_id = %L', (select a1 from ids))) > 0, 'site manager A1 sees A1 escrow objects');
select is(tests.count_where('alert_threads', format('site_id = %L', (select a2 from ids))), 0::bigint, 'site manager A1 cannot see A2 incident threads');
select is(tests.count_where('media_sessions', format('site_id = %L', (select a2 from ids))), 0::bigint, 'site manager A1 cannot see A2 live sessions');
select is(tests.count_where('appearance_embeddings', format('site_id = %L', (select a2 from ids))), 0::bigint, 'site manager A1 cannot search A2 appearances');

-- 5. per-kind tenant config permission: viewer (no role:manage) cannot read SSO
select tests.as_postgres();
insert into public.tenant_configs (tenant_id, kind, config) values ((select a from ids), 'sso', '{"enabled":true,"protocol":"oidc"}');
select tests.authenticate_as((select viewer_a from ids));
select is(tests.count_where('tenant_configs', 'kind = ''sso'''), 0::bigint, 'viewer cannot read the SSO config (role:manage)');
select tests.authenticate_as((select owner_a from ids));
select is(tests.count_where('tenant_configs', 'kind = ''sso'''), 1::bigint, 'owner reads the SSO config');
select tests.as_postgres();
select throws_ok(format($$insert into public.tenant_configs (tenant_id, kind, config) values (%L, 'billing_exception_rules', '{"client_secret":"x"}')$$, (select a from ids)),
  '23514', null, 'secrets never land in tenant_configs.config');

-- 6. self-only sessions, global status, staff-only registry
select tests.authenticate_as((select owner_a from ids));
select is(tests.count_where('user_sessions', 'true'), 1::bigint, 'a user sees only own sessions');
select is(tests.count_where('user_sessions', format('user_id = %L', (select owner_b from ids))), 0::bigint, 'owner A cannot see owner B sessions');
select ok(tests.count_where('status_incidents', 'true') > 0, 'platform status incidents are visible to signed-in users');
select is(tests.count_where('model_versions', 'true'), 0::bigint, 'tenant users cannot read the model registry');
select tests.authenticate_as((select super from ids));
select ok(tests.count_where('model_versions', 'true') > 0, 'platform staff read the model registry');

-- 7. built-in deterrence messages visible to everyone; custom ones per tenant
select tests.authenticate_as((select owner_a from ids));
select ok(tests.count_where('deterrence_messages', 'tenant_id is null') >= 4, 'built-in deterrence messages are visible');
select is(tests.count_where('deterrence_messages', format('tenant_id = %L', (select b from ids))), 0::bigint, 'tenant B custom messages are hidden from A');

-- 8. safety + anon
select tests.as_postgres();
select throws_ok(format($$insert into public.suppression_rules (tenant_id, camera_id, rule_id, region) select %L, id, 'platform.safety.fire_smoke', '[0,0,1,1]' from public.cameras where tenant_id = %L limit 1$$,
  (select a from ids), (select a from ids)), '23514', null, 'life-safety rules can never be suppressed');
select tests.as_anon();
select throws_ok($$select count(*) from public.live_shares$$, '42501', null, 'anon cannot read live share links');

select tests.as_postgres();
select * from finish();
rollback;
