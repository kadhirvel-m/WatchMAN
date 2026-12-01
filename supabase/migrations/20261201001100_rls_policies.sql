-- =============================================================================
-- WatchMAN 0011 — Row Level Security on EVERY table, privileges, PII column
-- restrictions, masked directory views.
--
-- Model:
--   * service_role (backend services inside the cluster) has BYPASSRLS.
--   * anon gets nothing.
--   * authenticated is governed by the policies below, all built from
--     wm.has_global / wm.tenants_with / wm.sites_with / wm.site_tenants_with,
--     each wrapped in (select ...) so it is evaluated once per statement.
-- =============================================================================

-- Expression builders -------------------------------------------------------
create or replace function wm._rls_read(p_perm text, p_site_col text, p_tenant_col text default 'tenant_id')
returns text language sql immutable as $$
  select case when p_site_col is null then
    format('((select wm.has_global(%1$L)) or %2$I = any ((select wm.tenants_with(%1$L))::uuid[]) or %2$I = any ((select wm.site_tenants_with(%1$L))::uuid[]))',
           p_perm, p_tenant_col)
  else
    format('((select wm.has_global(%1$L)) or %2$I = any ((select wm.tenants_with(%1$L))::uuid[]) or %3$I = any ((select wm.sites_with(%1$L))::uuid[])'
           ' or (%3$I is null and %2$I = any ((select wm.site_tenants_with(%1$L))::uuid[])))',
           p_perm, p_tenant_col, p_site_col)
  end
$$;

create or replace function wm._rls_write(p_perm text, p_site_col text, p_tenant_col text default 'tenant_id')
returns text language sql immutable as $$
  select case when p_site_col is null then
    format('((select wm.has_global(%1$L)) or %2$I = any ((select wm.tenants_with(%1$L))::uuid[]))', p_perm, p_tenant_col)
  else
    format('((select wm.has_global(%1$L)) or %2$I = any ((select wm.tenants_with(%1$L))::uuid[])'
           ' or (%3$I is not null and %3$I = any ((select wm.sites_with(%1$L))::uuid[])))', p_perm, p_tenant_col, p_site_col)
  end
$$;

-- Standard 4-policy set: select by p_read, insert/update/delete by p_write
-- (null p_write => no user writes; service_role only).
create or replace function wm._std_policies(p_table text, p_read text, p_write text, p_site_col text,
                                            p_extra_read text default null, p_tenant_col text default 'tenant_id')
returns void language plpgsql as $$
declare r text; w text;
begin
  r := wm._rls_read(p_read, p_site_col, p_tenant_col);
  if p_extra_read is not null then r := '(' || r || ' and ' || p_extra_read || ')'; end if;
  execute format('create policy %I on public.%I for select to authenticated using (%s)', p_table || '_select', p_table, r);
  if p_write is not null then
    w := wm._rls_write(p_write, p_site_col, p_tenant_col);
    execute format('create policy %I on public.%I for insert to authenticated with check (%s)', p_table || '_insert', p_table, w);
    execute format('create policy %I on public.%I for update to authenticated using (%s) with check (%s)', p_table || '_update', p_table, w, w);
    execute format('create policy %I on public.%I for delete to authenticated using (%s)', p_table || '_delete', p_table, w);
  end if;
end $$;

-- 1. Enable RLS on every table in public (and lock down every partition) ------
do $$
declare t record;
begin
  for t in select c.relname, c.relkind, c.relispartition from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','p') loop
    execute format('alter table public.%I enable row level security', t.relname);
    execute format('revoke all on public.%I from anon', t.relname);
    if t.relispartition then
      execute format('revoke all on public.%I from authenticated', t.relname);
    end if;
  end loop;
end $$;

-- 2. Standard tenant / site scoped tables -----------------------------------
select wm._std_policies('recorders',            'camera:read',        'camera:write',        'site_id');
select wm._std_policies('cameras',              'camera:read',        'camera:write',        'site_id');
select wm._std_policies('camera_health',        'camera:read',        null,                  'site_id');
select wm._std_policies('camera_status_changes','camera:read',        null,                  'site_id');
select wm._std_policies('zones',                'zone:read',          'zone:write',          'site_id');
select wm._std_policies('schedules',            'schedule:read',      'schedule:write',      'site_id');
select wm._std_policies('escalation_policies',  'alert_policy:read',  'alert_policy:write',  'site_id');
select wm._std_policies('rule_configs',         'rule:read',          'rule:write',          'site_id');
select wm._std_policies('site_connectors',      'connector:read',     'connector:write',     'site_id');
select wm._std_policies('site_surveys',         'survey:read',        'survey:write',        'site_id');
select wm._std_policies('config_versions',      'config:read',        null,                  'site_id');
-- shadow-mode rows are visible to WatchMAN staff only
select wm._std_policies('events',               'event:read',         null,                  'site_id', '(not is_shadow or (select wm.is_platform_staff()))');
select wm._std_policies('event_embeddings',     'event:read',         null,                  'site_id');
select wm._std_policies('clips',                'clip:read',          null,                  'site_id');
select wm._std_policies('evidence_packs',       'evidence:read',      'evidence:create',     'site_id');
select wm._std_policies('alerts',               'alert:read',         'alert:manage',        'site_id', '(not is_shadow or (select wm.is_platform_staff()))');
select wm._std_policies('staff',                'staff:read',         'staff:write',         'site_id');
select wm._std_policies('attendance',           'attendance:read',    'attendance:write',    'site_id');
select wm._std_policies('integrations',         'integration:read',   'integration:write',   'site_id');
select wm._std_policies('erp_records',          'erp_record:read',    null,                  'site_id');
select wm._std_policies('vehicles_seen',        'vehicle:read',       null,                  'site_id');
select wm._std_policies('maintenance_windows',  'maintenance:read',   'maintenance:write',   'site_id');
select wm._std_policies('reports',              'report:read',        null,                  'site_id');
select wm._std_policies('legal_holds',          'legal_hold:read',    'legal_hold:manage',   'site_id');
select wm._std_policies('support_tickets',      'support_ticket:read', null,                 'site_id');
-- tenant-level tables
select wm._std_policies('subscriptions',        'billing:read',       'billing:manage',      null);
select wm._std_policies('invoices',             'billing:read',       'billing:manage',      null);
select wm._std_policies('payments',             'billing:read',       'billing:manage',      null);
select wm._std_policies('api_keys',             'api_key:read',       'api_key:manage',      null);
select wm._std_policies('ai_usage',             'ai_usage:read',      null,                  null);
select wm._std_policies('data_requests',        'data_request:read',  null,                  null);

-- sites: the row's own id is the site
select wm._std_policies('sites', 'site:read', 'site:write', 'id');

-- 3. Child tables inherit visibility from their (RLS-protected) parent --------
create policy alert_recipients_select on public.alert_recipients for select to authenticated
  using (exists (select 1 from public.alerts p where p.id = alert_id) or user_id = (select auth.uid()));
create policy alert_deliveries_select on public.alert_deliveries for select to authenticated
  using (exists (select 1 from public.alerts p where p.id = alert_id));
create policy alert_acks_select on public.alert_acks for select to authenticated
  using (exists (select 1 from public.alerts p where p.id = alert_id));
create policy alert_acks_insert on public.alert_acks for insert to authenticated
  with check (user_id = (select auth.uid())
              and exists (select 1 from public.alerts p where p.id = alert_id and p.tenant_id = alert_acks.tenant_id
                            and ((select wm.has_global('alert:ack')) or p.tenant_id = any ((select wm.tenants_with('alert:ack'))::uuid[])
                                 or p.site_id = any ((select wm.sites_with('alert:ack'))::uuid[]))));

create policy staff_consents_select on public.staff_consents for select to authenticated
  using (exists (select 1 from public.staff s where s.id = staff_id and s.tenant_id = staff_consents.tenant_id
                   and ((select wm.has_global('staff_consent:read')) or s.tenant_id = any ((select wm.tenants_with('staff_consent:read'))::uuid[])
                        or s.site_id = any ((select wm.sites_with('staff_consent:read'))::uuid[]))));
create policy staff_consents_write on public.staff_consents for all to authenticated
  using (exists (select 1 from public.staff s where s.id = staff_id and s.tenant_id = staff_consents.tenant_id
                   and ((select wm.has_global('staff_consent:write')) or s.tenant_id = any ((select wm.tenants_with('staff_consent:write'))::uuid[])
                        or s.site_id = any ((select wm.sites_with('staff_consent:write'))::uuid[]))))
  with check (exists (select 1 from public.staff s where s.id = staff_id and s.tenant_id = staff_consents.tenant_id
                   and ((select wm.has_global('staff_consent:write')) or s.tenant_id = any ((select wm.tenants_with('staff_consent:write'))::uuid[])
                        or s.site_id = any ((select wm.sites_with('staff_consent:write'))::uuid[]))));

create policy staff_face_templates_select on public.staff_face_templates for select to authenticated
  using (exists (select 1 from public.staff s where s.id = staff_id and s.tenant_id = staff_face_templates.tenant_id
                   and ((select wm.has_global('staff:read')) or s.tenant_id = any ((select wm.tenants_with('staff:read'))::uuid[])
                        or s.site_id = any ((select wm.sites_with('staff:read'))::uuid[]))));
create policy staff_face_templates_insert on public.staff_face_templates for insert to authenticated
  with check (exists (select 1 from public.staff s where s.id = staff_id and s.tenant_id = staff_face_templates.tenant_id
                   and ((select wm.has_global('face_template:write')) or s.tenant_id = any ((select wm.tenants_with('face_template:write'))::uuid[])
                        or s.site_id = any ((select wm.sites_with('face_template:write'))::uuid[]))));
create policy staff_face_templates_delete on public.staff_face_templates for delete to authenticated
  using (exists (select 1 from public.staff s where s.id = staff_id and s.tenant_id = staff_face_templates.tenant_id
                   and ((select wm.has_global('face_template:delete')) or s.tenant_id = any ((select wm.tenants_with('face_template:delete'))::uuid[])
                        or s.site_id = any ((select wm.sites_with('face_template:delete'))::uuid[]))));

create policy integration_runs_select on public.integration_runs for select to authenticated
  using (exists (select 1 from public.integrations p where p.id = integration_id));
create policy invoice_lines_select on public.invoice_lines for select to authenticated
  using (exists (select 1 from public.invoices p where p.id = invoice_id));
create policy invoice_lines_write on public.invoice_lines for all to authenticated
  using ((select wm.has_global('billing:manage'))) with check ((select wm.has_global('billing:manage')));
create policy subscription_items_select on public.subscription_items for select to authenticated
  using (exists (select 1 from public.subscriptions p where p.id = subscription_id));
create policy subscription_items_write on public.subscription_items for all to authenticated
  using ((select wm.has_global('billing:manage'))) with check ((select wm.has_global('billing:manage')));

-- support tickets: customers create, WatchMAN manages; internal notes hidden
create policy support_tickets_insert on public.support_tickets for insert to authenticated
  with check (opened_by = (select auth.uid()) and ((select wm.has_global('support_ticket:create'))
              or tenant_id = any ((select wm.tenants_with('support_ticket:create'))::uuid[])
              or (site_id is not null and site_id = any ((select wm.sites_with('support_ticket:create'))::uuid[]))));
create policy support_tickets_update on public.support_tickets for update to authenticated
  using ((select wm.has_global('support_ticket:manage'))) with check ((select wm.has_global('support_ticket:manage')));
create policy support_ticket_comments_select on public.support_ticket_comments for select to authenticated
  using (exists (select 1 from public.support_tickets p where p.id = ticket_id)
         and (not internal or (select wm.has_global('support_ticket:manage'))));
create policy support_ticket_comments_insert on public.support_ticket_comments for insert to authenticated
  with check (author_id = (select auth.uid()) and exists (select 1 from public.support_tickets p where p.id = ticket_id)
              and ((select wm.has_global('support_ticket:manage'))
                   or (not internal and (tenant_id = any ((select wm.tenants_with('support_ticket:create'))::uuid[])
                                         or exists (select 1 from public.support_tickets p2 where p2.id = ticket_id
                                                      and p2.site_id = any ((select wm.sites_with('support_ticket:create'))::uuid[]))))));

-- data requests: create / process are separate permissions
create policy data_requests_insert on public.data_requests for insert to authenticated
  with check (status = 'received' and verified_at is null
              and ((select wm.has_global('data_request:create')) or tenant_id = any ((select wm.tenants_with('data_request:create'))::uuid[])
                   or exists (select 1 from public.sites s where s.tenant_id = data_requests.tenant_id
                                and s.id = any ((select wm.sites_with('data_request:create'))::uuid[]))));
create policy data_requests_update on public.data_requests for update to authenticated
  using ((select wm.has_global('data_request:process')) or tenant_id = any ((select wm.tenants_with('data_request:process'))::uuid[]))
  with check ((select wm.has_global('data_request:process')) or tenant_id = any ((select wm.tenants_with('data_request:process'))::uuid[]));

-- incidents: platform incidents visible to affected tenants; security cases tenant-scoped
create policy incidents_select on public.incidents for select to authenticated
  using ((select wm.has_global('incident:read'))
         or (kind = 'platform' and affected_tenant_ids && (select wm.my_tenant_ids()))
         or (kind = 'security_case' and (tenant_id = any ((select wm.tenants_with('incident:read'))::uuid[])
                                         or site_id = any ((select wm.sites_with('incident:read'))::uuid[])
                                         or (site_id is null and tenant_id = any ((select wm.site_tenants_with('incident:read'))::uuid[])))));
create policy incidents_write on public.incidents for all to authenticated
  using ((select wm.has_global('incident:write'))
         or (kind = 'security_case' and (tenant_id = any ((select wm.tenants_with('incident:write'))::uuid[])
                                         or (site_id is not null and site_id = any ((select wm.sites_with('incident:write'))::uuid[])))))
  with check ((select wm.has_global('incident:write'))
         or (kind = 'security_case' and (tenant_id = any ((select wm.tenants_with('incident:write'))::uuid[])
                                         or (site_id is not null and site_id = any ((select wm.sites_with('incident:write'))::uuid[])))));
create policy incident_timeline_select on public.incident_timeline for select to authenticated
  using (exists (select 1 from public.incidents p where p.id = incident_id) and (not internal or (select wm.has_global('incident:read'))));
create policy incident_timeline_insert on public.incident_timeline for insert to authenticated
  with check (actor_id = (select auth.uid()) and exists (select 1 from public.incidents p where p.id = incident_id
              and ((select wm.has_global('incident:write')) or (p.kind = 'security_case' and p.tenant_id = any ((select wm.tenants_with('incident:write'))::uuid[])))));

-- 4. Identity, tenancy and RBAC tables --------------------------------------
create policy tenants_select on public.tenants for select to authenticated
  using ((select wm.has_global('tenant:read')) or id = any ((select wm.tenants_with('tenant:read'))::uuid[])
         or id = any ((select wm.site_tenants_with('tenant:read'))::uuid[]));
create policy tenants_update on public.tenants for update to authenticated
  using ((select wm.has_global('tenant:write')) or id = any ((select wm.tenants_with('tenant:write'))::uuid[]))
  with check ((select wm.has_global('tenant:write')) or id = any ((select wm.tenants_with('tenant:write'))::uuid[]));
create policy tenants_insert on public.tenants for insert to authenticated with check ((select wm.has_global('tenant:create')));
create policy tenants_delete on public.tenants for delete to authenticated using ((select wm.has_global('tenant:delete')));

create policy dealers_select on public.dealers for select to authenticated
  using ((select wm.has_global('dealer:read')) or id = any ((select wm.dealers_with('dealer:read'))::uuid[]));
create policy dealers_update on public.dealers for update to authenticated
  using ((select wm.has_global('dealer:write')) or id = any ((select wm.dealers_with('dealer:write'))::uuid[]))
  with check ((select wm.has_global('dealer:write')) or id = any ((select wm.dealers_with('dealer:write'))::uuid[]));
create policy dealers_insert on public.dealers for insert to authenticated with check ((select wm.has_global('dealer:write')));

create policy dealer_tenants_select on public.dealer_tenants for select to authenticated
  using ((select wm.has_global('dealer:read')) or dealer_id = any ((select wm.dealers_with('dealer:read'))::uuid[])
         or tenant_id = any ((select wm.tenants_with('tenant:read'))::uuid[]));
create policy dealer_tenants_write on public.dealer_tenants for all to authenticated
  using ((select wm.has_global('dealer:manage_tenants'))) with check ((select wm.has_global('dealer:manage_tenants')));

create policy commissions_select on public.commissions for select to authenticated
  using ((select wm.has_global('commission:read')) or dealer_id = any ((select wm.dealers_with('commission:read'))::uuid[]));
create policy commissions_write on public.commissions for all to authenticated
  using ((select wm.has_global('commission:manage'))) with check ((select wm.has_global('commission:manage')));

-- profiles: self, or members of tenants where I can read members
create policy profiles_select on public.profiles for select to authenticated
  using (id = (select auth.uid())
         or (select wm.has_global('member:read'))
         or exists (select 1 from public.memberships m
                     where m.user_id = profiles.id and m.revoked_at is null
                       and (m.tenant_id = any ((select wm.tenants_with('member:read'))::uuid[])
                            or m.site_id = any ((select wm.sites_with('member:read'))::uuid[])
                            or m.dealer_id = any ((select wm.dealers_with('member:read'))::uuid[]))));
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
create policy profiles_update_admin on public.profiles for update to authenticated
  using ((select wm.has_global('member:manage'))) with check ((select wm.has_global('member:manage')));

create policy permissions_select on public.permissions for select to authenticated using (true);
create policy rule_definitions_select on public.rule_definitions for select to authenticated using (true);
create policy rule_definitions_write on public.rule_definitions for all to authenticated
  using ((select wm.has_global('rule_catalog:write'))) with check ((select wm.has_global('rule_catalog:write')));
create policy plans_select on public.plans for select to authenticated using (true);
create policy plans_write on public.plans for all to authenticated
  using ((select wm.has_global('plan:manage'))) with check ((select wm.has_global('plan:manage')));
create policy billing_settings_select on public.billing_settings for select to authenticated using (true);
create policy billing_settings_write on public.billing_settings for update to authenticated
  using ((select wm.has_global('billing:manage'))) with check ((select wm.has_global('billing:manage')));

create policy roles_select on public.roles for select to authenticated
  using (tenant_id is null or (select wm.has_global('role:read'))
         or tenant_id = any ((select wm.tenants_with('role:read'))::uuid[]) or tenant_id = any ((select wm.my_tenant_ids())::uuid[]));
create policy roles_write on public.roles for all to authenticated
  using ((tenant_id is null and (select wm.has_global('role:manage'))) or (tenant_id is not null and ((select wm.has_global('role:manage')) or tenant_id = any ((select wm.tenants_with('role:manage'))::uuid[]))))
  with check (not is_system and ((select wm.has_global('role:manage')) or tenant_id = any ((select wm.tenants_with('role:manage'))::uuid[])));
create policy role_permissions_select on public.role_permissions for select to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id));
create policy role_permissions_write on public.role_permissions for all to authenticated
  using (exists (select 1 from public.roles r where r.id = role_id and r.tenant_id is not null
                   and r.tenant_id = any ((select wm.tenants_with('role:manage'))::uuid[])) or (select wm.has_global('role:manage')))
  with check (exists (select 1 from public.roles r where r.id = role_id and r.tenant_id is not null
                   and r.tenant_id = any ((select wm.tenants_with('role:manage'))::uuid[])) or (select wm.has_global('role:manage')));

create policy memberships_select on public.memberships for select to authenticated
  using (user_id = (select auth.uid())
         or (select wm.has_global('member:read'))
         or tenant_id = any ((select wm.tenants_with('member:read'))::uuid[])
         or site_id = any ((select wm.sites_with('member:read'))::uuid[])
         or dealer_id = any ((select wm.dealers_with('member:read'))::uuid[]));
-- writes are further guarded by wm.check_membership_grant() (no escalation)
create policy memberships_write on public.memberships for all to authenticated
  using ((select wm.has_global('member:manage')) or tenant_id = any ((select wm.tenants_with('member:manage'))::uuid[])
         or (site_id is not null and site_id = any ((select wm.sites_with('member:manage'))::uuid[]))
         or dealer_id = any ((select wm.dealers_with('member:manage'))::uuid[]))
  with check ((select wm.has_global('member:manage')) or tenant_id = any ((select wm.tenants_with('member:manage'))::uuid[])
         or (site_id is not null and site_id = any ((select wm.sites_with('member:manage'))::uuid[]))
         or dealer_id = any ((select wm.dealers_with('member:manage'))::uuid[]));

-- 5. Platform / ops tables ---------------------------------------------------
create policy audit_logs_select on public.audit_logs for select to authenticated
  using ((select wm.has_global('audit:read')) or (tenant_id is not null and tenant_id = any ((select wm.tenants_with('audit:read'))::uuid[])));

create policy feature_flags_select on public.feature_flags for select to authenticated
  using ((select wm.has_global('feature_flag:read')) or tenant_id = any ((select wm.tenants_with('feature_flag:read'))::uuid[]));
create policy feature_flags_write on public.feature_flags for all to authenticated
  using ((select wm.has_global('feature_flag:manage'))) with check ((select wm.has_global('feature_flag:manage')));

create policy emergency_states_select on public.emergency_states for select to authenticated
  using (scope = 'global' or (select wm.has_global('emergency:read'))
         or tenant_id = any ((select wm.tenants_with('emergency:read'))::uuid[]) or site_id = any ((select wm.sites_with('emergency:read'))::uuid[])
         or (site_id is null and tenant_id = any ((select wm.site_tenants_with('emergency:read'))::uuid[])));
create policy emergency_states_insert on public.emergency_states for insert to authenticated
  with check (actor_id = (select auth.uid()) and ((select wm.has_global('emergency:trigger'))
              or (scope <> 'global' and (tenant_id = any ((select wm.tenants_with('emergency:trigger'))::uuid[])
                                         or (site_id is not null and site_id = any ((select wm.sites_with('emergency:trigger'))::uuid[]))))));
create policy emergency_states_update on public.emergency_states for update to authenticated
  using ((select wm.has_global('emergency:trigger'))
         or (scope <> 'global' and (tenant_id = any ((select wm.tenants_with('emergency:trigger'))::uuid[])
                                    or (site_id is not null and site_id = any ((select wm.sites_with('emergency:trigger'))::uuid[])))))
  with check ((select wm.has_global('emergency:trigger'))
         or (scope <> 'global' and (tenant_id = any ((select wm.tenants_with('emergency:trigger'))::uuid[])
                                    or (site_id is not null and site_id = any ((select wm.sites_with('emergency:trigger'))::uuid[])))));

create policy ai_provider_configs_select on public.ai_provider_configs for select to authenticated
  using ((select wm.has_global('ai_config:read')) or (tenant_id is not null and tenant_id = any ((select wm.tenants_with('ai_config:read'))::uuid[])));
create policy ai_provider_configs_write on public.ai_provider_configs for all to authenticated
  using ((select wm.has_global('ai_config:manage'))) with check ((select wm.has_global('ai_config:manage')));

create policy retention_policies_select on public.retention_policies for select to authenticated
  using (tenant_id is null or (select wm.has_global('retention:read')) or tenant_id = any ((select wm.tenants_with('retention:read'))::uuid[]));
create policy retention_policies_write on public.retention_policies for all to authenticated
  using ((select wm.has_global('retention:manage'))) with check ((select wm.has_global('retention:manage')));
create policy retention_runs_select on public.retention_runs for select to authenticated using ((select wm.has_global('retention:read')));
create policy storage_purge_queue_select on public.storage_purge_queue for select to authenticated using ((select wm.has_global('platform:ops')));

-- notification policies: tenant/site defaults by permission; personal rows by owner
create policy notification_policies_select on public.notification_policies for select to authenticated
  using (user_id = (select auth.uid()) or (user_id is null and ((select wm.has_global('alert_policy:read'))
         or tenant_id = any ((select wm.tenants_with('alert_policy:read'))::uuid[]) or site_id = any ((select wm.sites_with('alert_policy:read'))::uuid[])
         or (site_id is null and tenant_id = any ((select wm.site_tenants_with('alert_policy:read'))::uuid[])))));
create policy notification_policies_write on public.notification_policies for all to authenticated
  using ((user_id = (select auth.uid()) and tenant_id = any ((select wm.my_tenant_ids())::uuid[]))
         or ((select wm.has_global('alert_policy:write')) or tenant_id = any ((select wm.tenants_with('alert_policy:write'))::uuid[])
             or (site_id is not null and site_id = any ((select wm.sites_with('alert_policy:write'))::uuid[]))))
  with check ((user_id = (select auth.uid()) and tenant_id = any ((select wm.my_tenant_ids())::uuid[]))
         or ((select wm.has_global('alert_policy:write')) or tenant_id = any ((select wm.tenants_with('alert_policy:write'))::uuid[])
             or (site_id is not null and site_id = any ((select wm.sites_with('alert_policy:write'))::uuid[]))));

create policy notifications_inbox_select on public.notifications_inbox for select to authenticated using (user_id = (select auth.uid()));
create policy notifications_inbox_update on public.notifications_inbox for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy conversations_select on public.conversations for select to authenticated
  using (user_id = (select auth.uid()) or (select wm.has_global('conversation:read')) or tenant_id = any ((select wm.tenants_with('conversation:read'))::uuid[]));
create policy chat_messages_select on public.chat_messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_id));

create policy token_revocations_select on public.token_revocations for select to authenticated using (user_id = (select auth.uid()));
-- idempotency_keys: service_role only (RLS enabled, no policies)

-- 6. Column-level protection of secrets / PII --------------------------------
--    API roles can never read ciphertext, secret references or key hashes.
--    NOTE: clients must select explicit columns (not *) on these tables, or use
--    the *_directory views.
create or replace function wm.hide_columns(p_table regclass, p_hidden text[]) returns void
language plpgsql as $$
declare v_cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_cols
    from pg_attribute a where a.attrelid = p_table and a.attnum > 0 and not a.attisdropped and a.attname <> all (p_hidden);
  execute format('revoke select, insert, update on %s from authenticated', p_table);
  execute format('grant select (%s) on %s to authenticated', v_cols, p_table);
end $$;

alter table public.profiles             add column phone_masked text generated always as (wm.mask_phone(phone_e164)) stored;
alter table public.staff                add column phone_masked text generated always as (wm.mask_phone(phone_e164)) stored;
alter table public.alert_recipients     add column phone_masked text generated always as (wm.mask_phone(phone_e164)) stored;
alter table public.conversations        add column phone_masked text generated always as (wm.mask_phone(phone_e164)) stored;
alter table public.data_requests        add column subject_phone_masked text generated always as (wm.mask_phone(subject_phone_e164)) stored;

select wm.hide_columns('public.cameras',              array['credential_secret_id']);
select wm.hide_columns('public.recorders',            array['credential_secret_id']);
select wm.hide_columns('public.integrations',         array['credential_secret_id']);
select wm.hide_columns('public.ai_provider_configs',  array['credential_secret_id']);
select wm.hide_columns('public.staff_face_templates', array['template_ciphertext','nonce']);
select wm.hide_columns('public.api_keys',             array['key_hash']);
select wm.hide_columns('public.profiles',             array['phone_e164']);
select wm.hide_columns('public.staff',                array['phone_e164']);
select wm.hide_columns('public.alert_recipients',     array['phone_e164']);
select wm.hide_columns('public.conversations',        array['phone_e164']);
select wm.hide_columns('public.data_requests',        array['subject_phone_e164']);

-- re-grant the writable columns (writes still pass RLS + triggers)
grant insert (tenant_id, site_id, recorder_id, channel, name, kind, rtsp_url_main, rtsp_url_sub, onvif_profile, analysis_enabled,
              analysis_fps, use_main_stream, resolution, codec, profiles, reference_snapshot_key),
      update (site_id, recorder_id, channel, name, kind, rtsp_url_main, rtsp_url_sub, onvif_profile, analysis_enabled,
              analysis_fps, use_main_stream, resolution, codec, profiles, reference_snapshot_key, deleted_at)
  on public.cameras to authenticated;
grant insert (tenant_id, site_id, name, vendor, model, firmware, host, rtsp_port, http_port, channels, max_sessions),
      update (name, vendor, model, firmware, host, rtsp_port, http_port, channels, max_sessions, deleted_at)
  on public.recorders to authenticated;
grant insert (tenant_id, site_id, kind, name, provider, config, schedule_cron, field_mapping, status, created_by),
      update (name, provider, config, schedule_cron, field_mapping, status, deleted_at)
  on public.integrations to authenticated;
grant insert (tenant_id, staff_id, consent_id, model, template_ciphertext, nonce, key_id, algo, quality_score, enrolled_by)
  on public.staff_face_templates to authenticated;
grant insert (tenant_id, name, prefix, key_hash, scopes, site_ids, allowed_cidrs, created_by, expires_at),
      update (name, revoked_at, revoked_by)
  on public.api_keys to authenticated;
grant update (full_name, locale, timezone, avatar_path, whatsapp_opt_in_at, whatsapp_opted_out_at) on public.profiles to authenticated;
grant insert (tenant_id, site_id, profile_id, employee_code, full_name, phone_e164, designation, erp_salesperson_ref, attendance_mode, active, joined_on, left_on),
      update (site_id, profile_id, employee_code, full_name, phone_e164, designation, erp_salesperson_ref, attendance_mode, active, joined_on, left_on, deleted_at)
  on public.staff to authenticated;
grant insert (tenant_id, request_type, subject_type, subject_staff_id, subject_profile_id, subject_phone_e164, subject_name, description, received_via, requested_by),
      update (status, verified_at, verified_by, verification_method, rejection_reason, completed_at)
  on public.data_requests to authenticated;
grant update (locale, status) on public.conversations to authenticated;
revoke update on public.alerts from authenticated;
grant update (status, resolved_at, resolved_by, resolution_note, legal_hold) on public.alerts to authenticated;
revoke update on public.notifications_inbox from authenticated;
grant update (read_at) on public.notifications_inbox to authenticated;

-- audit_logs: nobody but triggers / service_role writes, nobody mutates
revoke insert, update, delete, truncate on public.audit_logs from authenticated;
revoke update, delete, truncate on public.audit_logs from service_role;

-- 7. Masked directory views (security_invoker => RLS of the caller applies) ---
create view public.profiles_directory with (security_invoker = true, security_barrier = true) as
  select id, full_name, email, phone_masked, locale, avatar_path, is_platform_staff, last_seen_at, disabled_at
    from public.profiles where deleted_at is null;
create view public.staff_directory with (security_invoker = true, security_barrier = true) as
  select id, tenant_id, site_id, employee_code, full_name, phone_masked, designation, attendance_mode, active, joined_on, left_on
    from public.staff where deleted_at is null;
revoke all on public.profiles_directory, public.staff_directory from anon;
grant select on public.profiles_directory, public.staff_directory to authenticated;

-- Reveal a full phone number: requires pii:read in scope; every reveal is audited.
create or replace function public.reveal_phone(p_kind text, p_id uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v_phone text; v_tenant uuid; v_site uuid;
begin
  if (select auth.uid()) is null then raise exception 'authentication required' using errcode = 'insufficient_privilege'; end if;
  if p_kind = 'staff' then
    select phone_e164, tenant_id, site_id into v_phone, v_tenant, v_site from public.staff where id = p_id;
  elsif p_kind = 'profile' then
    if p_id = (select auth.uid()) then
      select phone_e164 into v_phone from public.profiles where id = p_id;
      return v_phone;
    end if;
    select p.phone_e164, m.tenant_id, m.site_id into v_phone, v_tenant, v_site
      from public.profiles p join public.memberships m on m.user_id = p.id and m.revoked_at is null
     where p.id = p_id and wm.has_permission('pii:read', m.tenant_id, m.site_id) limit 1;
  else
    raise exception 'unknown kind %', p_kind using errcode = 'invalid_parameter_value';
  end if;
  if v_phone is null then return null; end if;
  if not (wm.has_global('pii:read') or wm.has_permission('pii:read', v_tenant, v_site)) then
    raise exception 'permission denied: pii:read' using errcode = 'insufficient_privilege';
  end if;
  insert into public.audit_logs (tenant_id, site_id, actor_id, actor_type, action, resource_type, resource_id, details)
  values (v_tenant, v_site, (select auth.uid()), 'user', 'pii.phone_revealed', p_kind, p_id::text, '{}'::jsonb);
  return v_phone;
end $$;
revoke all on function public.reveal_phone(text, uuid) from public, anon;
grant execute on function public.reveal_phone(text, uuid) to authenticated;

-- Effective permissions RPC for the web UI
create or replace function public.my_permissions(p_tenant_id uuid default null, p_site_id uuid default null)
returns setof text language sql stable security invoker set search_path = '' as $$
  select wm.my_permissions(p_tenant_id, p_site_id)
$$;
revoke all on function public.my_permissions(uuid, uuid) from public, anon;
grant execute on function public.my_permissions(uuid, uuid) to authenticated;
revoke all on function public.search_events(uuid, extensions.vector, int, timestamptz, timestamptz, uuid[], uuid[], real) from public, anon;
grant execute on function public.search_events(uuid, extensions.vector, int, timestamptz, timestamptz, uuid[], uuid[], real) to authenticated, service_role;

-- 8. Guard: fail the migration if any public table lacks RLS -----------------
do $$
declare v text;
begin
  select string_agg(c.relname, ', ') into v from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity;
  if v is not null then raise exception 'RLS not enabled on: %', v; end if;
  select string_agg(c.relname, ', ') into v from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition
     and c.relname not in ('idempotency_keys')
     and not exists (select 1 from pg_policy p where p.polrelid = c.oid);
  if v is not null then raise exception 'tables without any policy: %', v; end if;
end $$;
