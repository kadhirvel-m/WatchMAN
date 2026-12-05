-- Migration 20261206000100 (contract v1.2.2): invitation previews, withdraw_consent
-- requests and the declared subject type of public privacy requests.
begin;
select plan(16);

create temp table ids as select
  'aaaaaaaa-0000-0000-0000-000000000001'::uuid as a, 'bbbbbbbb-0000-0000-0000-000000000001'::uuid as b,
  'aaaaaaaa-0000-0000-0001-000000000001'::uuid as a1,
  '11111111-0000-0000-0000-000000000001'::uuid as owner_a, '22222222-0000-0000-0000-000000000001'::uuid as owner_b;
grant select on ids to public;

-- 1. schema
select has_table('public', 'invitations', 'invitations table exists');
select ok((select relrowsecurity from pg_class where oid = 'public.invitations'::regclass), 'invitations has RLS enabled');
select ok('withdraw_consent' = any (enum_range(null::public.data_request_type)::text[]), 'data_request_type has withdraw_consent');
select has_column('public', 'data_requests', 'declared_subject_type', 'data_requests.declared_subject_type exists');

-- 2. constraints (service role writes, as the gateway does)
select tests.as_service();
create temp table usr as select id from public.profiles where id = (select owner_a from ids);
grant select on usr to public;
select lives_ok(format($$insert into public.invitations (id, tenant_id, user_id, role_key, scope_type, token_hash, expires_at)
  values ('1e000000-0000-4000-8000-000000000001', %L, %L, 'viewer', 'tenant', repeat('a', 64), now() + interval '7 days')$$,
  (select a from ids), (select owner_a from ids)), 'a tenant-scoped invitation can be stored');
select lives_ok(format($$insert into public.invitations (tenant_id, site_id, user_id, role_key, scope_type, token_hash, expires_at)
  values (%L, %L, %L, 'site_manager', 'site', repeat('b', 64), now() + interval '7 days')$$,
  (select a from ids), (select a1 from ids), (select owner_a from ids)), 'a site-scoped invitation can be stored');
select throws_ok(format($$insert into public.invitations (tenant_id, user_id, role_key, scope_type, token_hash, expires_at)
  values (%L, %L, 'viewer', 'site', repeat('c', 64), now() + interval '7 days')$$, (select a from ids), (select owner_a from ids)),
  '23514', null, 'site scope needs a site');
select throws_ok(format($$insert into public.invitations (tenant_id, user_id, role_key, scope_type, token_hash, expires_at)
  values (%L, %L, 'viewer', 'tenant', repeat('d', 64), now() + interval '90 days')$$, (select a from ids), (select owner_a from ids)),
  '23514', null, 'an invitation cannot live longer than 30 days');
select throws_ok(format($$insert into public.invitations (tenant_id, user_id, role_key, scope_type, token_hash, expires_at)
  values (%L, %L, 'viewer', 'tenant', 'not-a-hash', now() + interval '7 days')$$, (select a from ids), (select owner_a from ids)),
  '23514', null, 'only a sha256 of the token is stored');
select throws_ok(format($$insert into public.invitations (tenant_id, site_id, user_id, role_key, scope_type, token_hash, expires_at)
  values (%L, %L, %L, 'viewer', 'site', repeat('e', 64), now() + interval '7 days')$$, (select b from ids), (select a1 from ids), (select owner_a from ids)),
  '23503', null, 'a site of another tenant is refused');

-- 3. isolation: owners see their own tenant's invitations, never the token hash; anon sees nothing
select tests.authenticate_as((select owner_a from ids));
select is(tests.count_where('invitations', 'tenant_id = ''aaaaaaaa-0000-0000-0000-000000000001'''), 3::bigint, 'tenant A owner sees its invitations');
select throws_ok($$select token_hash from public.invitations$$, '42501', null, 'the token hash is not readable by clients');
select tests.authenticate_as((select owner_b from ids));
select is(tests.count_where('invitations', 'tenant_id = ''aaaaaaaa-0000-0000-0000-000000000001'''), 0::bigint, 'tenant B owner sees none of tenant A''s');
select tests.as_anon();
select throws_ok($$select id from public.invitations$$, '42501', null, 'anon cannot read invitations');

-- 4. public privacy intake values
select tests.as_service();
select lives_ok(format($$insert into public.data_requests (tenant_id, request_type, subject_type, subject_name, declared_subject_type, received_via)
  values (%L, 'withdraw_consent', 'contact', 'Ravi', 'vendor', 'web')$$, (select a from ids)), 'a withdraw_consent request from a vendor can be stored');
select throws_ok(format($$insert into public.data_requests (tenant_id, request_type, subject_type, subject_name, declared_subject_type)
  values (%L, 'access', 'contact', 'Ravi', 'alien')$$, (select a from ids)), '23514', null, 'declared_subject_type is constrained');

select * from finish();
rollback;
