-- Web panel completion (migration 20261203000100): new permissions, dealer_leads
-- RLS, PDF bookkeeping columns and the invoice-PDF storage policy.
begin;
select plan(24);

-- ------------------------------------------------------------ 1. permissions
select ok(exists (select 1 from public.permissions where key = 'camera:manage' and not platform_only), 'camera:manage exists (tenant-grantable)');
select ok((select platform_only from public.permissions where key = 'retention:manage'), 'raw retention policy edits stay platform-only');
select ok(exists (select 1 from public.role_permissions rp join public.roles r on r.id = rp.role_id
                   where r.key = 'tenant_owner' and r.tenant_id is null and rp.permission_key = 'tenant:write'), 'tenant_owner may choose the retention tier (tenant:write)');
select ok(not exists (select 1 from public.role_permissions rp join public.roles r on r.id = rp.role_id
                       where r.key = 'tenant_admin' and r.tenant_id is null and rp.permission_key = 'tenant:write'), 'tenant_admin may not choose the retention tier');
select is((select count(*)::int from public.role_permissions rp join public.roles r on r.id = rp.role_id
            where r.tenant_id is null and rp.permission_key = 'camera:manage'
              and r.key in ('super_admin','ops_engineer','tenant_owner','tenant_admin','technician','dealer_admin','dealer_agent')), 7,
          'camera:manage granted to every role that operates cameras');
select ok(not exists (select 1 from public.role_permissions rp join public.roles r on r.id = rp.role_id
                       where r.key = 'viewer' and rp.permission_key = 'camera:manage'), 'viewer cannot reconnect cameras');
select is((select count(*)::int from public.permissions p where not exists (select 1 from public.role_permissions rp join public.roles r on r.id = rp.role_id
            where r.key = 'super_admin' and rp.permission_key = p.key)), 0, 'super_admin still holds every permission');

-- ------------------------------------------------------------ 2. dealer_leads
select has_table('public', 'dealer_leads', 'dealer_leads exists');
select ok((select relrowsecurity from pg_class where oid = 'public.dealer_leads'::regclass), 'dealer_leads has RLS');
select ok(exists (select 1 from pg_trigger where tgrelid = 'public.dealer_leads'::regclass and tgname = 'trg_dealer_leads_audit'), 'dealer_leads changes are audited');

select tests.authenticate_as('66666666-0000-0000-0000-000000000001');
select lives_ok($$insert into public.dealer_leads (dealer_id, business_name, phone_e164, city, vertical, est_cameras)
                  values ('dddddddd-0000-0000-0000-000000000001', 'Sri Murugan Jewellers', '+919876543210', 'Madurai', 'jewellery', 16)$$,
                'dealer admin creates a lead for own dealer');
select throws_ok($$insert into public.dealer_leads (dealer_id, business_name, phone_e164)
                   values (gen_random_uuid(), 'Other dealer lead', '+919876543211')$$,
                 null, null, 'dealer admin cannot create a lead for another dealer');
select throws_ok($$insert into public.dealer_leads (dealer_id, business_name)
                   values ('dddddddd-0000-0000-0000-000000000001', 'No contact')$$,
                 '23514', null, 'a lead needs a phone or an email');
select throws_ok($$update public.dealer_leads set status = 'lost' where business_name = 'Sri Murugan Jewellers'$$,
                 '23514', null, 'lost leads need a reason');
select lives_ok($$update public.dealer_leads set status = 'qualified', notes = 'visited store' where business_name = 'Sri Murugan Jewellers'$$,
                'dealer admin moves the lead along the pipeline');
select is((select count(*)::int from public.dealer_leads), 1, 'dealer admin sees own leads');

select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select is((select count(*)::int from public.dealer_leads), 0, 'tenant owner cannot see dealer leads');
select throws_ok($$insert into public.dealer_leads (dealer_id, business_name, phone_e164)
                   values ('dddddddd-0000-0000-0000-000000000001', 'Owner lead', '+919876543212')$$,
                 null, null, 'tenant owner cannot create dealer leads');
select tests.authenticate_as('55555555-0000-0000-0000-000000000001');
select is((select count(*)::int from public.dealer_leads), 1, 'super admin sees every lead');
select tests.as_postgres();

-- ------------------------------------------------------------ 3. PDF bookkeeping
insert into public.invoices (id, tenant_id) values ('aaaaaaaa-1111-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001');
insert into public.data_requests (id, tenant_id, request_type, subject_type)
  values ('aaaaaaaa-2222-0000-0000-000000000001', 'aaaaaaaa-0000-0000-0000-000000000001', 'erasure', 'visitor');
select throws_ok($$update public.invoices set pdf_storage_key = 'bbbbbbbb-0000-0000-0000-000000000001/invoices/x.pdf'
                   where id = 'aaaaaaaa-1111-0000-0000-000000000001'$$,
                 '23514', null, 'invoice PDF keys must carry the invoice tenant prefix');
select throws_ok($$update public.data_requests set certificate_pdf_key = 'bbbbbbbb-0000-0000-0000-000000000001/data_requests/x/certificate.pdf'
                   where id = 'aaaaaaaa-2222-0000-0000-000000000001'$$,
                 '23514', null, 'certificate PDF keys must carry the tenant prefix');
select has_column('public', 'evidence_packs', 'pdf_sha256', 'evidence_packs.pdf_sha256 exists');

-- ------------------------------------------------------------ 4. invoice PDF storage policy
insert into storage.objects (bucket_id, name) values
  ('exports', 'aaaaaaaa-0000-0000-0000-000000000001/invoices/inv-a.pdf'),
  ('exports', 'bbbbbbbb-0000-0000-0000-000000000001/invoices/inv-b.pdf');
select tests.authenticate_as('11111111-0000-0000-0000-000000000001');
select is((select string_agg(name, ',') from storage.objects where bucket_id = 'exports' and name like '%/invoices/%'),
          'aaaaaaaa-0000-0000-0000-000000000001/invoices/inv-a.pdf', 'billing:read holders read only their own tenant invoice PDFs');
select tests.authenticate_as('44444444-0000-0000-0000-000000000001');
select is((select count(*)::int from storage.objects where bucket_id = 'exports' and name like '%/invoices/%'), 0, 'viewer (no billing:read) reads no invoice PDFs');
select tests.as_postgres();

select * from finish();
rollback;
