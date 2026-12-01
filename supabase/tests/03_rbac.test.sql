-- RBAC helper semantics: scopes, site read inheritance, frozen tenants (P11),
-- expiry/revocation, escalation guard, custom roles, platform-only perms.
begin;
select plan(32);
create table tests.staff_ids as select id, tenant_id from public.staff;
grant select on tests.staff_ids to public;

\set A '''aaaaaaaa-0000-0000-0000-000000000001'''
\set B '''bbbbbbbb-0000-0000-0000-000000000001'''
\set A1 '''aaaaaaaa-0000-0000-0001-000000000001'''
\set A2 '''aaaaaaaa-0000-0000-0001-000000000002'''
\set OWNER_A '''11111111-0000-0000-0000-000000000001'''
\set MGR '''33333333-0000-0000-0000-000000000001'''
\set VIEWER '''44444444-0000-0000-0000-000000000001'''
\set SUPER '''55555555-0000-0000-0000-000000000001'''
\set AUDITOR '''77777777-0000-0000-0000-000000000001'''
\set TECH '''99999999-0000-0000-0000-000000000001'''
\set ADMIN_A '''aaaa0000-0000-0000-0000-00000000000e'''

select ok(not wm.has_permission('event:read', :A), 'no auth.uid() => no permission');

select tests.authenticate_as(:OWNER_A);
select ok(wm.has_permission('event:read', :A, :A1), 'owner A: event:read on A/A1');
select ok(not wm.has_permission('event:read', :B), 'owner A: no event:read on B');
select ok(wm.has_permission('legal_hold:manage', :A), 'owner A: legal_hold:manage');
select ok(not wm.has_permission('billing:manage', :A), 'owner A: billing:manage is platform-only');
select ok(not wm.has_permission('event:read'), 'owner A: no global grant');
select ok('emergency:trigger' in (select public.my_permissions(:A)), 'my_permissions lists emergency:trigger for owner');
select tests.as_postgres();

select tests.authenticate_as(:MGR);
select ok(wm.has_permission('event:read', :A, :A1), 'site manager: event:read on own site');
select ok(not wm.has_permission('event:read', :A, :A2), 'site manager: no event:read on other site');
select ok(wm.has_permission('rule:read', :A, null), 'site manager: :read applies to tenant-level rows of own tenant');
select ok(not wm.has_permission('rule:write', :A, null), 'site manager: writes never apply to tenant-level rows');
select ok(not wm.has_permission('event:read', :B, :A1), 'site manager: site id with a foreign tenant id is rejected');
select tests.as_postgres();

select tests.authenticate_as(:VIEWER);
select ok(wm.has_permission('alert:ack', :A, :A2) and not wm.has_permission('alert:manage', :A), 'viewer can ack but not manage alerts');
select ok(not wm.has_permission('pii:read', :A), 'viewer cannot reveal PII');
select throws_ok(format($$select public.reveal_phone('staff', %L)$$, (select id from tests.staff_ids where tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001' limit 1)),
                 '42501', null, 'viewer reveal_phone denied');
select tests.as_postgres();

select tests.authenticate_as(:MGR);
select ok(public.reveal_phone('staff', (select id from tests.staff_ids s where s.id in (select id from public.staff_directory) limit 1)) = '+919876543210', 'site manager reveals staff phone (pii:read)');
select tests.as_postgres();
select ok(exists (select 1 from public.audit_logs where action = 'pii.phone_revealed'), 'phone reveal is audited');

select tests.authenticate_as(:AUDITOR);
select ok(wm.has_permission('audit:read', :A) and not wm.has_permission('camera:write', :A), 'auditor reads audit log, cannot write');
select ok((select count(*) from public.audit_logs) > 0, 'auditor sees tenant audit rows');
select tests.as_postgres();

select tests.authenticate_as(:TECH);
select ok(wm.has_permission('camera:credentials_write', :A, :A2) and not wm.has_permission('event:read', :A, :A2), 'technician: credentials yes, events no');
select tests.as_postgres();

select tests.authenticate_as(:SUPER);
select ok(wm.has_permission('event:read', :B, null) and wm.has_permission('billing:manage'), 'super_admin: global everything');
select tests.as_postgres();

-- P11 frozen tenant: read survives, writes (except billing/DPDP/ack) are removed
update public.tenants set status = 'read_only' where id = :A;
select tests.authenticate_as(:OWNER_A);
select ok(wm.has_permission('event:read', :A), 'P11 read_only tenant keeps read');
select ok(not wm.has_permission('zone:write', :A), 'P11 read_only tenant loses config writes');
select ok(wm.has_permission('alert:ack', :A) and wm.has_permission('data_request:create', :A), 'P11 read_only tenant can still ack alerts and file DPDP requests');
select tests.as_postgres();
update public.tenants set status = 'active' where id = :A;

-- expiry / revocation
update public.memberships set expires_at = now() - interval '1 minute' where user_id = :VIEWER;
select tests.authenticate_as(:VIEWER);
select ok(not wm.has_permission('event:read', :A), 'expired membership grants nothing');
select tests.as_postgres();

-- escalation guard: tenant_admin cannot grant tenant_owner (lacks legal_hold:manage etc.)
select tests.authenticate_as(:ADMIN_A);
select throws_ok(format($$insert into public.memberships (user_id, role_id, scope_type, tenant_id) values (%L, (select id from public.roles where key = 'tenant_owner' and tenant_id is null), 'tenant', %L)$$,
                 '44444444-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001'),
                 '42501', null, 'tenant_admin cannot grant a role with permissions it lacks');
select lives_ok(format($$insert into public.memberships (user_id, role_id, scope_type, tenant_id, site_id) values (%L, (select id from public.roles where key = 'viewer' and tenant_id is null), 'site', %L, %L)$$,
                 '44444444-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0001-000000000001'),
                 'tenant_admin can grant viewer at site scope');
select throws_ok(format($$insert into public.memberships (user_id, role_id, scope_type) values (%L, (select id from public.roles where key = 'super_admin' and tenant_id is null), 'global')$$,
                 'aaaa0000-0000-0000-0000-00000000000e'), '42501', null, 'tenant_admin cannot self-grant super_admin');
select tests.as_postgres();

-- custom roles
select throws_ok($$insert into public.role_permissions (role_id, permission_key)
                   select id, 'billing:manage' from public.roles where key = 'night_guard' and tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
                 '42501', null, 'platform-only permission cannot be added to a custom role');
select throws_ok($$insert into public.memberships (user_id, role_id, scope_type, tenant_id)
                   select '44444444-0000-0000-0000-000000000001', id, 'tenant', 'bbbbbbbb-0000-0000-0000-000000000001'
                     from public.roles where key = 'night_guard' and tenant_id = 'aaaaaaaa-0000-0000-0000-000000000001'$$,
                 '23514', null, 'custom role of tenant A cannot be granted in tenant B');
select lives_ok($$select tests.grant_role('44444444-0000-0000-0000-000000000001', 'auditor', 'tenant', 'aaaaaaaa-0000-0000-0000-000000000001')$$, 'service path can grant');
select ok(exists (select 1 from public.audit_logs where action = 'memberships.insert'), 'membership changes are audited');

select * from finish();
rollback;
