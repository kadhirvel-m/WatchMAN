-- Emergency controls, maintenance (N06), feature flags, alert acks, config versioning (P13), rule catalog
begin;
select plan(16);

\set A '''aaaaaaaa-0000-0000-0000-000000000001'''
\set A1 '''aaaaaaaa-0000-0000-0001-000000000001'''

select throws_ok($$insert into public.emergency_states (scope, tenant_id, action, reason, expires_at) values ('tenant', 'aaaaaaaa-0000-0000-0000-000000000001', 'lockdown', 'test', now() + interval '5 days')$$,
                 '23514', null, 'emergency states must auto-expire within 72h');
select ok(exists (select 1 from wm.active_emergencies(:A, :A1) where action = 'mute'), 'active site mute visible to services');
select tests.authenticate_as('aaaa0000-0000-0000-0000-00000000000e');
select throws_ok($$insert into public.emergency_states (scope, tenant_id, action, reason, actor_id, expires_at)
                   values ('tenant', 'aaaaaaaa-0000-0000-0000-000000000001', 'lockdown', 'test', 'aaaa0000-0000-0000-0000-00000000000e', now() + interval '1 hour')$$,
                 '42501', null, 'tenant_admin cannot trigger emergency (owner / super_admin only)');
select tests.as_postgres();
select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select lives_ok($$insert into public.emergency_states (scope, tenant_id, action, reason, actor_id, expires_at)
                  values ('tenant', 'aaaaaaaa-0000-0000-0000-000000000001', 'lockdown', 'robbery attempt nearby', '11111111-0000-0000-0000-000000000001', now() + interval '6 hours')$$,
                'tenant_owner triggers lockdown');
select throws_ok($$insert into public.emergency_states (scope, action, reason, actor_id, expires_at)
                   values ('global', 'mute', 'test', '11111111-0000-0000-0000-000000000001', now() + interval '1 hour')$$, '42501', null, 'only platform can mute globally');
select tests.as_postgres();
select ok(exists (select 1 from public.audit_logs where action = 'emergency_states.insert'), 'emergency actions audited');

-- N06 maintenance windows
select ok(not wm.in_maintenance(:A, :A1, null, now()), 'not in maintenance now');
select ok(wm.in_maintenance(:A, :A1, null, now() + interval '1 day 1 hour'), 'in maintenance during window');

-- feature flag precedence: site > tenant > global
select ok(wm.flag_enabled('search.semantic', :A) and not wm.flag_enabled('search.semantic', 'bbbbbbbb-0000-0000-0000-000000000002'), 'tenant flag overrides global');
insert into public.feature_flags (key, tenant_id, site_id, enabled) values ('search.semantic', :A, :A1, false);
select ok(not wm.flag_enabled('search.semantic', :A, :A1), 'site flag overrides tenant flag');

-- alert ack -> status + event feedback (training data)
select tests.authenticate_as('44444444-0000-0000-0000-000000000001');
insert into public.alert_acks (alert_id, tenant_id, user_id, action, via)
select id, tenant_id, '44444444-0000-0000-0000-000000000001', 'false_alarm', 'mobile' from public.alerts where site_id = :A1;
select tests.as_postgres();
select ok((select a.status = 'false_alarm' and e.feedback = 'false_alarm' from public.alerts a join public.events e on e.id = a.event_id and e.started_at = a.event_started_at
            where a.site_id = :A1), 'false_alarm ack updates alert status and event feedback');

-- P13 config versioning
update public.zones set polygon = '[[0,0],[0.5,0],[0.5,0.5]]' where site_id = :A1;
select ok((select version = 2 from public.zones where site_id = :A1), 'P13 zone version bumped');
select ok((select count(*) from public.config_versions where entity_type = 'zones' and site_id = :A1) >= 2, 'P13 zone snapshots kept for rollback');
select throws_ok($$update public.zones set polygon = '[[0,0],[2,0],[1,1]]'$$, '23514', null, 'P13 invalid polygon rejected (coordinates must be 0..1)');
select ok(not exists (select 1 from public.config_versions where snapshot ? 'credential_secret_id'), 'config snapshots never contain secret references');

-- rule catalog sanity
select ok((select bool_and(name ? 'ta' and name ? 'en') from public.rule_definitions), 'every rule has Tamil and English names');

select * from finish();
rollback;
