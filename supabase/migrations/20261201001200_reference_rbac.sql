-- =============================================================================
-- WatchMAN 0012 — reference data: permissions, system roles, role matrix.
-- (Data migration kept separate from DDL. Idempotent: safe to re-run.)
-- Matrix documented in docs/enterprise/rbac.md.
-- =============================================================================

insert into public.permissions (key, description, platform_only, sensitive) values
  ('tenant:read','View tenant profile and settings',false,false),
  ('tenant:write','Edit tenant profile, GSTIN, timezone, settings',false,false),
  ('tenant:create','Create tenants',true,false),
  ('tenant:delete','Delete / offboard tenants',true,false),
  ('tenant:suspend','Change tenant billing status (grace/read-only/paused)',true,false),
  ('dealer:read','View dealer profile',false,false),
  ('dealer:write','Edit dealer profile',false,false),
  ('dealer:manage_tenants','Link / unlink tenants to dealers',true,false),
  ('site:read','View sites',false,false),
  ('site:write','Create / edit / decommission sites',false,false),
  ('camera:read','View recorders, cameras and health',false,false),
  ('camera:write','Add / edit / remove recorders and cameras',false,false),
  ('camera:credentials_write','Set DVR/camera credentials (write-only)',false,true),
  ('camera:live_view','Open live view / snapshots',false,true),
  ('connector:read','View secure connectors',false,false),
  ('connector:write','Provision / revoke secure connectors',false,false),
  ('survey:read','View site surveys',false,false),
  ('survey:write','Create / submit site surveys',false,false),
  ('zone:read','View zones',false,false),
  ('zone:write','Draw / edit zones',false,false),
  ('schedule:read','View schedules',false,false),
  ('schedule:write','Edit schedules',false,false),
  ('rule:read','View rule configuration',false,false),
  ('rule:write','Enable / tune rules',false,false),
  ('rule_catalog:write','Edit the global rule catalog',true,false),
  ('config:read','View configuration history',false,false),
  ('config:rollback','Roll back configuration versions',false,false),
  ('event:read','View detected events',false,true),
  ('event:export','Export events (CSV/PDF)',false,true),
  ('alert:read','View alerts and delivery status',false,false),
  ('alert:ack','Acknowledge / mark alerts',false,false),
  ('alert:manage','Resolve, assign, legal-hold alerts',false,false),
  ('alert_policy:read','View escalation / notification policies',false,false),
  ('alert_policy:write','Edit escalation / notification policies',false,false),
  ('clip:read','Watch clips and snapshots',false,true),
  ('clip:request','Request on-demand clips',false,true),
  ('clip:export','Download / share clips',false,true),
  ('evidence:read','View evidence packs',false,true),
  ('evidence:create','Build and seal evidence packs',false,true),
  ('staff:read','View staff',false,false),
  ('staff:write','Add / edit staff',false,false),
  ('staff_consent:read','View staff consents',false,true),
  ('staff_consent:write','Record / withdraw staff consents',false,true),
  ('face_template:write','Enrol consented staff faces',false,true),
  ('face_template:delete','Delete staff face templates',false,true),
  ('attendance:read','View attendance',false,false),
  ('attendance:write','Mark / correct attendance',false,false),
  ('pii:read','Reveal full phone numbers (audited)',false,true),
  ('integration:read','View integrations and runs',false,false),
  ('integration:write','Configure integrations',false,false),
  ('integration:run','Trigger integration runs / uploads',false,false),
  ('erp_record:read','View imported ERP records',false,false),
  ('vehicle:read','View ANPR gate ledger',false,false),
  ('member:read','View users and memberships',false,false),
  ('member:manage','Invite users, grant / revoke roles',false,false),
  ('role:read','View roles',false,false),
  ('role:manage','Create / edit custom roles',false,false),
  ('billing:read','View subscription, invoices, payments',false,false),
  ('billing:manage','Manage subscriptions, invoices, payments',true,false),
  ('commission:read','View dealer commissions',false,false),
  ('commission:manage','Approve / pay dealer commissions',true,false),
  ('plan:manage','Edit price list',true,false),
  ('api_key:read','View API keys (metadata)',false,false),
  ('api_key:manage','Create / revoke API keys',false,true),
  ('audit:read','Read audit log',false,true),
  ('feature_flag:read','View feature flags',false,false),
  ('feature_flag:manage','Change feature flags / kill switches',true,false),
  ('emergency:read','View emergency states',false,false),
  ('emergency:trigger','Mute / pause / force-escalate / lockdown',false,false),
  ('maintenance:read','View maintenance windows',false,false),
  ('maintenance:write','Schedule maintenance windows',false,false),
  ('incident:read','View incidents / security cases',false,false),
  ('incident:write','Open / update incidents',false,false),
  ('support_ticket:read','View support tickets',false,false),
  ('support_ticket:create','Open tickets and comment',false,false),
  ('support_ticket:manage','Triage / resolve tickets, internal notes',true,false),
  ('ai_config:read','View AI provider policy',false,false),
  ('ai_config:manage','Edit AI provider chains / budgets',true,false),
  ('ai_usage:read','View AI usage and cost',false,false),
  ('assistant:use','Use the natural-language assistant',false,false),
  ('conversation:read','Read assistant conversation history of others',false,true),
  ('data_request:read','View DPDP data requests',false,true),
  ('data_request:create','Log DPDP data requests',false,true),
  ('data_request:process','Verify / execute DPDP data requests',false,true),
  ('retention:read','View retention policies and runs',false,false),
  ('retention:manage','Change retention policies, run retention',true,false),
  ('legal_hold:read','View legal holds',false,false),
  ('legal_hold:manage','Place / release legal holds',false,true),
  ('notification:read','Read own in-app notifications',false,false),
  ('report:read','View reports',false,false),
  ('platform:ops','Platform operations (queues, partitions, health)',true,false),
  ('platform:impersonate','Support impersonation (audited)',true,true)
on conflict (key) do update set description = excluded.description, platform_only = excluded.platform_only, sensitive = excluded.sensitive;

insert into public.roles (key, name, description, is_system, allowed_scopes) values
  ('super_admin','Super admin','WatchMAN platform administrator (all permissions)',true,'{global}'),
  ('support_agent','Support agent','WatchMAN support desk: read-mostly, tuning, tickets',true,'{global}'),
  ('ops_engineer','Ops engineer','WatchMAN operations: cameras, flags, incidents, emergency',true,'{global}'),
  ('dealer_admin','Dealer admin','Channel partner administrator for linked tenants (no video access)',true,'{dealer}'),
  ('dealer_agent','Dealer agent','Channel partner installer / support (no video access)',true,'{dealer}'),
  ('tenant_owner','Owner','Customer owner: full control of the tenant',true,'{tenant}'),
  ('tenant_admin','Admin','Customer administrator (no legal hold / DPDP execution / emergency)',true,'{tenant}'),
  ('site_manager','Site manager','Runs one site (or all sites when granted at tenant scope)',true,'{tenant,site}'),
  ('viewer','Viewer','Read-only alerts, events, clips; can acknowledge alerts',true,'{tenant,site}'),
  ('auditor','Auditor','Read-only compliance view incl. audit log; no PII reveal',true,'{global,tenant}'),
  ('technician','Technician','Installs and maintains cameras / connectors (no video history)',true,'{global,dealer,tenant,site}')
on conflict (key) where tenant_id is null do update set name = excluded.name, description = excluded.description, allowed_scopes = excluded.allowed_scopes;

-- role matrix ---------------------------------------------------------------
create temporary table _matrix (role_key text, perm text) on commit drop;

-- super_admin: everything
insert into _matrix select 'super_admin', key from public.permissions;

insert into _matrix select 'support_agent', unnest(array[
  'tenant:read','dealer:read','site:read','camera:read','connector:read','survey:read','zone:read','zone:write',
  'schedule:read','rule:read','rule:write','config:read','event:read','alert:read','alert:ack','alert_policy:read',
  'clip:read','clip:request','evidence:read','staff:read','staff_consent:read','attendance:read','integration:read',
  'integration:run','erp_record:read','vehicle:read','member:read','role:read','billing:read','api_key:read',
  'feature_flag:read','emergency:read','maintenance:read','maintenance:write','incident:read','incident:write',
  'support_ticket:read','support_ticket:create','support_ticket:manage','ai_config:read','ai_usage:read',
  'data_request:read','retention:read','legal_hold:read','notification:read','report:read']);

insert into _matrix select 'ops_engineer', unnest(array[
  'tenant:read','dealer:read','site:read','camera:read','camera:write','camera:credentials_write','connector:read',
  'connector:write','survey:read','zone:read','schedule:read','rule:read','rule_catalog:write','config:read',
  'config:rollback','event:read','alert:read','clip:request','feature_flag:read','feature_flag:manage','emergency:read',
  'emergency:trigger','maintenance:read','maintenance:write','incident:read','incident:write','support_ticket:read',
  'ai_config:read','ai_config:manage','ai_usage:read','retention:read','audit:read','report:read','notification:read',
  'platform:ops']);

insert into _matrix select 'dealer_admin', unnest(array[
  'dealer:read','dealer:write','tenant:read','site:read','site:write','camera:read','camera:write','camera:credentials_write',
  'connector:read','connector:write','survey:read','survey:write','zone:read','zone:write','schedule:read','schedule:write',
  'rule:read','rule:write','config:read','alert_policy:read','member:read','member:manage','role:read','billing:read',
  'commission:read','maintenance:read','maintenance:write','support_ticket:read','support_ticket:create','report:read',
  'notification:read']);

insert into _matrix select 'dealer_agent', unnest(array[
  'dealer:read','tenant:read','site:read','camera:read','camera:write','camera:credentials_write','connector:read',
  'connector:write','survey:read','survey:write','zone:read','zone:write','schedule:read','rule:read','config:read',
  'maintenance:read','maintenance:write','support_ticket:read','support_ticket:create','notification:read']);

-- tenant_owner: every tenant-grantable permission except dealer/commission ones
insert into _matrix select 'tenant_owner', key from public.permissions
 where not platform_only and resource not in ('dealer','commission');

insert into _matrix select 'tenant_admin', key from public.permissions
 where not platform_only and resource not in ('dealer','commission')
   and key not in ('tenant:write','legal_hold:manage','data_request:process','emergency:trigger','conversation:read');

insert into _matrix select 'site_manager', unnest(array[
  'tenant:read','site:read','camera:read','camera:live_view','connector:read','zone:read','zone:write','schedule:read',
  'schedule:write','rule:read','rule:write','config:read','event:read','event:export','alert:read','alert:ack','alert:manage',
  'alert_policy:read','clip:read','clip:request','clip:export','evidence:read','evidence:create','staff:read','staff:write',
  'staff_consent:read','staff_consent:write','face_template:write','face_template:delete','attendance:read','attendance:write',
  'pii:read','vehicle:read','erp_record:read','member:read','maintenance:read','maintenance:write','incident:read',
  'incident:write','support_ticket:read','support_ticket:create','report:read','notification:read','assistant:use',
  'emergency:read','data_request:create']);

insert into _matrix select 'viewer', unnest(array[
  'tenant:read','site:read','camera:read','camera:live_view','zone:read','schedule:read','rule:read','event:read',
  'alert:read','alert:ack','clip:read','evidence:read','vehicle:read','report:read','notification:read','assistant:use',
  'emergency:read','maintenance:read','incident:read']);

insert into _matrix select 'auditor', unnest(array[
  'tenant:read','site:read','camera:read','zone:read','schedule:read','rule:read','config:read','event:read','alert:read',
  'alert_policy:read','clip:read','evidence:read','staff:read','staff_consent:read','attendance:read','integration:read',
  'erp_record:read','vehicle:read','member:read','role:read','billing:read','api_key:read','audit:read','emergency:read',
  'maintenance:read','incident:read','support_ticket:read','ai_usage:read','conversation:read','data_request:read',
  'retention:read','legal_hold:read','notification:read','report:read']);

insert into _matrix select 'technician', unnest(array[
  'tenant:read','site:read','camera:read','camera:write','camera:credentials_write','camera:live_view','connector:read',
  'connector:write','survey:read','survey:write','zone:read','zone:write','schedule:read','rule:read','config:read',
  'maintenance:read','maintenance:write','support_ticket:read','support_ticket:create','notification:read']);

do $$
declare v text;
begin
  select string_agg(distinct m.perm, ', ') into v from _matrix m left join public.permissions p on p.key = m.perm where p.key is null;
  if v is not null then raise exception 'role matrix references unknown permissions: %', v; end if;
end $$;

insert into public.role_permissions (role_id, permission_key)
select r.id, m.perm from _matrix m join public.roles r on r.key = m.role_key and r.tenant_id is null
on conflict do nothing;

-- New permissions added by later migrations are granted to super_admin automatically.
create or replace function wm.grant_new_permission_to_super_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.role_permissions (role_id, permission_key)
  select r.id, new.key from public.roles r where r.key = 'super_admin' and r.tenant_id is null
  on conflict do nothing;
  return new;
end $$;
create or replace trigger trg_permissions_super_admin after insert on public.permissions
  for each row execute function wm.grant_new_permission_to_super_admin();
