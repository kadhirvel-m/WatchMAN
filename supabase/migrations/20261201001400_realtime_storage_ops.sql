-- =============================================================================
-- WatchMAN 0014 — audit triggers, realtime publication, storage buckets + RLS,
-- partition maintenance scheduling, final function privileges
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Audit triggers on security-relevant tables
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['tenants','dealers','dealer_tenants','memberships','roles','role_permissions','api_keys',
                           'feature_flags','emergency_states','maintenance_windows','legal_holds','retention_policies',
                           'data_requests','staff_consents','staff_face_templates','ai_provider_configs','subscriptions',
                           'cameras','recorders','integrations','site_connectors','evidence_packs','billing_settings'] loop
    execute format('create trigger trg_%1$s_audit after insert or update or delete on public.%1$I
                    for each row execute function wm.audit_row_change()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Realtime (dashboard live updates). RLS is enforced per subscriber.
-- events is partitioned => publish via the partition root.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
alter publication supabase_realtime set (publish_via_partition_root = true);
do $$
declare t text;
begin
  foreach t in array array['alerts','camera_health','events','emergency_states','notifications_inbox'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Storage: private buckets, object paths always start with the tenant id
--   clips/<tenant_id>/<site_id>/<camera_id>/<yyyy>/<mm>/<dd>/<clip_id>.mp4
--   snapshots/<tenant_id>/<site_id>/<camera_id>/<yyyy>/<mm>/<dd>/<event_id>.jpg
--   evidence/<tenant_id>/<site_id>/<pack_id>/...   evidence/<tenant_id>/consents/<staff_id>/...
--   exports/<tenant_id>/<user_id>/...   exports/<tenant_id>/reports/...   exports/<tenant_id>/data_requests/...
--   imports/<tenant_id>/<integration_id>/<file>
--   avatars/<tenant_id>/<user_id>/avatar.<ext>
-- Clips/snapshots are written only by services (service_role); users get
-- short-lived signed URLs from the gateway, which audits every clip view.
-- ---------------------------------------------------------------------------
create or replace function wm.path_uuid(p_name text, p_index int) returns uuid
language sql immutable parallel safe as $$
  select case when split_part(p_name, '/', p_index) ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
              then split_part(p_name, '/', p_index)::uuid end
$$;
create or replace function wm.path_seg(p_name text, p_index int) returns text
language sql immutable parallel safe as $$ select nullif(split_part(p_name, '/', p_index), '') $$;
grant execute on function wm.path_uuid(text, int), wm.path_seg(text, int) to authenticated, service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('clips','clips',false, 209715200, array['video/mp4','video/webm']),
  ('snapshots','snapshots',false, 5242880, array['image/jpeg','image/png','image/webp']),
  ('evidence','evidence',false, 524288000, array['application/pdf','application/zip','video/mp4','application/json','image/jpeg','image/png']),
  ('exports','exports',false, 524288000, array['text/csv','application/pdf','application/zip','application/json','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']),
  ('imports','imports',false, 52428800, array['text/csv','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-excel','application/json']),
  ('avatars','avatars',false, 2097152, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- site-aware read helper for storage paths <tenant>/<site>/...
create or replace function wm.can_read_tenant_site_path(p_perm text, p_name text) returns boolean
language sql stable security definer set search_path = '' as $$
  select wm.path_uuid(p_name, 1) is not null and (
       wm.has_global(p_perm)
    or wm.path_uuid(p_name, 1) = any (wm.tenants_with(p_perm))
    or (wm.path_uuid(p_name, 2) = any (wm.sites_with(p_perm))
        and exists (select 1 from public.sites s where s.id = wm.path_uuid(p_name, 2) and s.tenant_id = wm.path_uuid(p_name, 1))))
$$;
grant execute on function wm.can_read_tenant_site_path(text, text) to authenticated, service_role;

create policy wm_clips_read on storage.objects for select to authenticated
  using (bucket_id = 'clips' and wm.can_read_tenant_site_path('clip:read', name));
create policy wm_snapshots_read on storage.objects for select to authenticated
  using (bucket_id = 'snapshots' and wm.can_read_tenant_site_path('event:read', name));

create policy wm_evidence_read on storage.objects for select to authenticated
  using (bucket_id = 'evidence' and (
         (wm.path_seg(name, 2) = 'consents' and (wm.has_global('staff_consent:read') or wm.path_uuid(name, 1) = any (wm.tenants_with('staff_consent:read'))))
      or (wm.path_seg(name, 2) <> 'consents' and wm.can_read_tenant_site_path('evidence:read', name))));
create policy wm_evidence_consent_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'evidence' and wm.path_seg(name, 2) = 'consents'
              and (wm.has_global('staff_consent:write') or wm.path_uuid(name, 1) = any (wm.tenants_with('staff_consent:write'))));

create policy wm_exports_read on storage.objects for select to authenticated
  using (bucket_id = 'exports' and wm.path_uuid(name, 1) is not null and (
         (wm.path_uuid(name, 2) = (select auth.uid()) and wm.path_uuid(name, 1) = any (wm.my_tenant_ids()))
      or (wm.path_seg(name, 2) = 'reports' and (wm.has_global('report:read') or wm.path_uuid(name, 1) = any (wm.tenants_with('report:read'))
                                                or wm.path_uuid(name, 1) = any (wm.site_tenants_with('report:read'))))
      or (wm.path_seg(name, 2) = 'data_requests' and (wm.has_global('data_request:read') or wm.path_uuid(name, 1) = any (wm.tenants_with('data_request:read'))))));

create policy wm_imports_read on storage.objects for select to authenticated
  using (bucket_id = 'imports' and (wm.has_global('integration:read') or wm.path_uuid(name, 1) = any (wm.tenants_with('integration:read'))));
create policy wm_imports_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'imports' and (wm.has_global('integration:run') or wm.path_uuid(name, 1) = any (wm.tenants_with('integration:run'))));

create policy wm_avatars_read on storage.objects for select to authenticated
  using (bucket_id = 'avatars' and (wm.path_uuid(name, 2) = (select auth.uid()) or wm.path_uuid(name, 1) = any (wm.my_tenant_ids())));
create policy wm_avatars_write on storage.objects for insert to authenticated
  with check (bucket_id = 'avatars' and wm.path_uuid(name, 2) = (select auth.uid()) and wm.path_uuid(name, 1) = any (wm.my_tenant_ids()));
create policy wm_avatars_update on storage.objects for update to authenticated
  using (bucket_id = 'avatars' and wm.path_uuid(name, 2) = (select auth.uid()))
  with check (bucket_id = 'avatars' and wm.path_uuid(name, 2) = (select auth.uid()) and wm.path_uuid(name, 1) = any (wm.my_tenant_ids()));
create policy wm_avatars_delete on storage.objects for delete to authenticated
  using (bucket_id = 'avatars' and wm.path_uuid(name, 2) = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Partition maintenance + scheduling
-- ---------------------------------------------------------------------------
create or replace function wm.maintain_partitions() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb := '{}'::jsonb;
begin
  v := v || jsonb_build_object('events_created', wm.ensure_monthly_partitions('public.events'::regclass, 1, 6));
  v := v || jsonb_build_object('audit_logs_created', wm.ensure_monthly_partitions('public.audit_logs'::regclass, 1, 6));
  v := v || jsonb_build_object('chat_messages_created', wm.ensure_monthly_partitions('public.chat_messages'::regclass, 1, 6));
  v := v || jsonb_build_object('audit_logs_dropped',
        wm.drop_old_partitions('public.audit_logs'::regclass, greatest(1, (wm.retention_days(null, 'audit_logs') / 30) + 1)));
  return v;
end $$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    begin
      create extension if not exists pg_cron;
      perform cron.schedule('wm-maintain-partitions', '17 20 * * *', 'select wm.maintain_partitions()');   -- 01:47 IST
      perform cron.schedule('wm-apply-retention', '43 20 * * *', 'select count(*) from wm.apply_retention()');  -- 02:13 IST
    exception when others then
      raise notice 'pg_cron not schedulable here (%); run wm.maintain_partitions() and wm.apply_retention() from the gateway scheduler', sqlerrm;
    end;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Final function privileges: wm.* is closed by default; open what policies,
-- triggers and services need.
-- ---------------------------------------------------------------------------
revoke all on all functions in schema wm from public;
alter default privileges in schema wm revoke execute on functions from public;

grant execute on function
  wm.perm_is_read(text), wm.perm_allowed_when_frozen(text), wm.my_grants(text), wm.has_global(text),
  wm.tenants_with(text), wm.sites_with(text), wm.site_tenants_with(text), wm.has_permission(text, uuid, uuid),
  wm.has_dealer_permission(text, uuid), wm.dealers_with(text), wm.my_tenant_ids(), wm.is_platform_staff(),
  wm.my_permissions(uuid, uuid), wm.mask_phone(text), wm.is_e164(text), wm.is_gstin(text), wm.uuid_v7(),
  wm.is_valid_shape(jsonb, int), wm.path_uuid(text, int), wm.path_seg(text, int), wm.can_read_tenant_site_path(text, text),
  wm.set_camera_credentials(uuid, text, text), wm.set_recorder_credentials(uuid, text, text), wm.execute_erasure(uuid),
  wm.flag_enabled(text, uuid, uuid)
to authenticated, service_role;

grant execute on function
  wm.get_camera_credentials(uuid), wm.secret_put(text, text, uuid), wm.secret_get(uuid), wm.secret_delete(uuid),
  wm.resolve_api_key(text), wm.apply_retention(timestamptz, integer), wm.maintain_partitions(),
  wm.ensure_monthly_partitions(regclass, int, int), wm.drop_old_partitions(regclass, int), wm.active_emergencies(uuid, uuid),
  wm.in_maintenance(uuid, uuid, uuid, timestamptz), wm.ai_spend_today_paise(uuid), wm.retention_days(uuid, text),
  wm.is_held(uuid, uuid, uuid, timestamptz, uuid), wm.recompute_invoice(uuid)
to service_role;
