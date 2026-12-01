-- =============================================================================
-- WatchMAN development seed (Supabase local / dev project only — never prod).
-- Reference data (roles, permissions, plans, rule catalog) lives in migrations;
-- this file only adds a demo jewellery shop and a demo logistics hub.
-- Users: sign up via Supabase Auth, then grant a role, e.g.
--   insert into public.memberships (user_id, role_id, scope_type, tenant_id)
--   select '<auth user id>', id, 'tenant', '0de30000-0000-4000-8000-000000000001'
--     from public.roles where key = 'tenant_owner' and tenant_id is null;
-- =============================================================================

insert into public.tenants (id, slug, name, vertical, status, default_locale, state_code) values
  ('0de30000-0000-4000-8000-000000000001', 'demo-jewellers', 'Demo Jewellers', 'jewellery', 'shadow', 'ta', '33'),
  ('0de30000-0000-4000-8000-000000000002', 'demo-logistics', 'Demo Logistics', 'logistics', 'shadow', 'en', '33')
on conflict (id) do nothing;

insert into public.sites (id, tenant_id, code, name, kind, business_hours) values
  ('0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8000-000000000001', 'TNAGAR', 'T Nagar showroom', 'showroom',
   '{"mon_sat":["10:00","21:00"],"sun":["11:00","20:00"]}'),
  ('0de30000-0000-4000-8001-000000000002', '0de30000-0000-4000-8000-000000000002', 'HOSUR', 'Hosur hub', 'hub', '{"all":["00:00","24:00"]}')
on conflict (id) do nothing;

insert into public.recorders (id, tenant_id, site_id, name, vendor, host, channels) values
  ('0de30000-0000-4000-8002-000000000001', '0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', 'Showroom DVR', 'xmeye', '10.66.0.10', 8),
  ('0de30000-0000-4000-8002-000000000002', '0de30000-0000-4000-8000-000000000002', '0de30000-0000-4000-8001-000000000002', 'Hub NVR', 'dahua', '10.66.1.10', 16)
on conflict (id) do nothing;

insert into public.cameras (id, tenant_id, site_id, recorder_id, channel, name, kind, analysis_enabled, analysis_fps, use_main_stream) values
  ('0de30000-0000-4000-8003-000000000001', '0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8002-000000000001', 1, 'Entrance', 'entrance', true, 3, false),
  ('0de30000-0000-4000-8003-000000000002', '0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8002-000000000001', 2, 'Counter 1 overhead', 'counter_overhead', true, 5, true),
  ('0de30000-0000-4000-8003-000000000003', '0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8002-000000000001', 3, 'Safe room', 'safe', true, 2, false),
  ('0de30000-0000-4000-8003-000000000004', '0de30000-0000-4000-8000-000000000002', '0de30000-0000-4000-8001-000000000002', '0de30000-0000-4000-8002-000000000002', 1, 'Gate ANPR', 'anpr', true, 8, true),
  ('0de30000-0000-4000-8003-000000000005', '0de30000-0000-4000-8000-000000000002', '0de30000-0000-4000-8001-000000000002', '0de30000-0000-4000-8002-000000000002', 2, 'Dock 1', 'dock', true, 3, false)
on conflict (id) do nothing;

insert into public.zones (tenant_id, site_id, camera_id, name, kind, shape_type, polygon, direction) values
  ('0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8003-000000000001', 'Door line', 'door_line', 'line', '[[0.2,0.8],[0.8,0.8]]', 'in'),
  ('0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8003-000000000002', 'Counter surface', 'counter_surface', 'polygon', '[[0.1,0.4],[0.9,0.4],[0.9,0.6],[0.1,0.6]]', null),
  ('0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8003-000000000002', 'Staff side', 'counter_staff', 'polygon', '[[0.1,0.0],[0.9,0.0],[0.9,0.4],[0.1,0.4]]', null),
  ('0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8003-000000000002', 'Customer side', 'counter_customer', 'polygon', '[[0.1,0.6],[0.9,0.6],[0.9,1.0],[0.1,1.0]]', null),
  ('0de30000-0000-4000-8000-000000000002', '0de30000-0000-4000-8001-000000000002', '0de30000-0000-4000-8003-000000000004', 'Gate lane 1', 'gate_lane', 'polygon', '[[0.2,0.2],[0.8,0.2],[0.8,0.9],[0.2,0.9]]', null),
  ('0de30000-0000-4000-8000-000000000002', '0de30000-0000-4000-8001-000000000002', '0de30000-0000-4000-8003-000000000005', 'Dock 1 bay', 'dock', 'polygon', '[[0.0,0.3],[1.0,0.3],[1.0,1.0],[0.0,1.0]]', null)
on conflict do nothing;

insert into public.schedules (id, tenant_id, site_id, name, kind, windows) values
  ('0de30000-0000-4000-8004-000000000001', '0de30000-0000-4000-8000-000000000001', '0de30000-0000-4000-8001-000000000001', 'Showroom hours', 'business_hours',
   '[{"days":[1,2,3,4,5,6],"start":"10:00","end":"21:00"},{"days":[7],"start":"11:00","end":"20:00"}]')
on conflict (id) do nothing;

insert into public.escalation_policies (tenant_id, name, levels, is_default) values
  ('0de30000-0000-4000-8000-000000000001', 'Owner then manager',
   '[{"level":0,"after_s":0,"targets":[{"role":"tenant_owner","channels":["whatsapp"]}]},
     {"level":1,"after_s":120,"targets":[{"role":"site_manager","channels":["whatsapp","voice"]}]},
     {"level":2,"after_s":600,"targets":[{"watchman_support":true}]}]', true)
on conflict do nothing;

-- enable every v1 rule whose pack matches the demo tenants' vertical (shadow mode)
insert into public.rule_configs (tenant_id, site_id, rule_id, shadow, schedule_id)
select s.tenant_id, s.id, r.id, true, case when r.default_schedule_kind = 'business_hours' then '0de30000-0000-4000-8004-000000000001'::uuid end
  from public.sites s join public.tenants t on t.id = s.tenant_id
  join public.rule_definitions r on r.phase = 'v1' and (r.vertical = t.vertical::text or r.vertical = 'platform')
 where s.id in ('0de30000-0000-4000-8001-000000000001', '0de30000-0000-4000-8001-000000000002')
   and (r.default_schedule_kind <> 'business_hours' or s.id = '0de30000-0000-4000-8001-000000000001')
on conflict do nothing;

insert into public.subscriptions (tenant_id, plan_id, status, retention_days, current_period_end, trial_end)
select '0de30000-0000-4000-8000-000000000001', id, 'trialing', 30, now() + interval '30 days', now() + interval '14 days' from public.plans where code = 'jewellery_pro'
on conflict do nothing;
insert into public.subscriptions (tenant_id, plan_id, status, retention_days, current_period_end, trial_end)
select '0de30000-0000-4000-8000-000000000002', id, 'trialing', 90, now() + interval '30 days', now() + interval '14 days' from public.plans where code = 'logistics_m'
on conflict do nothing;
