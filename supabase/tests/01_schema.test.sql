-- Schema contract: every contracts/README.md §5 table exists, RLS everywhere,
-- partitions, pgvector/HNSW, buckets, realtime publication, reference data.
begin;
select plan(20);

select is(
  (select count(*)::int from unnest(array[
  'tenants','dealers','dealer_tenants','profiles','roles','permissions','role_permissions','memberships','sites','cameras',
  'camera_health','zones','rule_definitions','rule_configs','schedules','events','event_embeddings','alerts','alert_recipients',
  'alert_deliveries','alert_acks','escalation_policies','notification_policies','clips','staff','staff_consents',
  'staff_face_templates','attendance','integrations','integration_runs','erp_records','vehicles_seen','plans','subscriptions',
  'invoices','payments','commissions','api_keys','audit_logs','feature_flags','emergency_states','maintenance_windows',
  'ai_provider_configs','ai_usage','conversations','chat_messages','incidents','incident_timeline','support_tickets',
  'data_requests','retention_policies','notifications_inbox']) t where to_regclass('public.' || t) is null),
  0, 'all 52 contract tables exist');

select is((select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','p') and not c.relrowsecurity), null,
          'RLS enabled on every public table and partition');

select is((select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','p') and c.relispartition
              and has_table_privilege('authenticated', c.oid, 'SELECT')), null,
          'partitions are not directly readable by authenticated');

select is((select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','p') and has_table_privilege('anon', c.oid, 'SELECT')), null,
          'anon has no SELECT on any table');

select is((select string_agg(c.relname, ',') from pg_class c join pg_namespace n on n.oid = c.relnamespace
            join pg_attribute a on a.attrelid = c.oid and a.attname = 'tenant_id'
            where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition and a.attnotnull is null), null,
          'tenant tables carry tenant_id');

select is((select array_agg(c.relname::text order by c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind = 'p'), array['audit_logs','chat_messages','events'], 'events, audit_logs, chat_messages are partitioned');

select ok((select count(*) from pg_inherits where inhparent = 'public.events'::regclass) >= 8, 'events has >= 8 monthly partitions pre-created');
select ok(to_regclass('public.events_p' || to_char(now() + interval '5 months', 'YYYYMM')) is not null, 'events partition exists 5 months ahead');
select ok(exists (select 1 from pg_extension where extname = 'vector'), 'pgvector installed');
select ok(exists (select 1 from pg_indexes where indexname = 'event_embeddings_hnsw' and indexdef ilike '%hnsw%vector_cosine_ops%'), 'HNSW cosine index on event_embeddings');
select ok(exists (select 1 from pg_indexes where indexname = 'events_started_brin' and indexdef ilike '%brin%'), 'BRIN index on events.started_at');
select ok(exists (select 1 from pg_indexes where indexname = 'events_attributes_gin' and indexdef ilike '%gin%'), 'GIN index on events.attributes');
select set_eq($$select id from storage.buckets$$, array['clips','snapshots','evidence','exports','imports','avatars','assistant','surveys'], 'storage buckets');
select ok(not exists (select 1 from storage.buckets where public), 'all buckets private');
select set_eq($$select tablename::text from pg_publication_tables where pubname = 'supabase_realtime'$$,
              array['alerts','camera_health','events','emergency_states','notifications_inbox'], 'realtime publication tables');
select is((select count(*)::int from public.roles where is_system), 11, '11 system roles seeded');
select ok((select count(*) from public.permissions) >= 90, 'fine-grained permissions seeded');
select is((select count(*)::int from public.permissions p where not exists (select 1 from public.role_permissions rp join public.roles r on r.id = rp.role_id where r.key = 'super_admin' and rp.permission_key = p.key)), 0, 'super_admin holds every permission');
select ok((select count(*) from public.rule_definitions where custom_tenant_id is null) = 57 and
          (select count(distinct pack) from public.rule_definitions) = 11, 'rule catalog: 57 rules in 11 packs (4 jewellery, 4 logistics, platform.health, platform.emergency, platform.notify)');
select results_eq($$select code, price_paise from public.plans where code in ('jewellery_basic','jewellery_pro','logistics_s','logistics_m','logistics_l') order by code$$,
  $$values ('jewellery_basic'::text, 199900::bigint), ('jewellery_pro', 299900), ('logistics_l', 2500000), ('logistics_m', 1200000), ('logistics_s', 500000)$$,
  'plan prices in paise match docs/04');

select * from finish();
rollback;
