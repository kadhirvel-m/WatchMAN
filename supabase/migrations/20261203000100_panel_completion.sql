-- =============================================================================
-- WatchMAN 0021 — web panel completion (forward-only, idempotent where possible)
--   1. permission camera:manage (force a stream reconnect). The tenant retention
--      tier is chosen with tenant:write (owner-only among system roles) within
--      the plan limit; raw retention policy edits stay platform-only
--      (retention:manage).
--   2. public.dealer_leads (dealer sales pipeline) + RLS + audit
--   3. generated PDF bookkeeping: invoices.pdf_sha256, evidence_packs.pdf_sha256,
--      data_requests.certificate_pdf_key / certificate_pdf_sha256
--   4. storage: exports/<tenant_id>/invoices/... readable with billing:read
--   5. integration_runs.retry_of (manual re-run of a failed import from the
--      retained source file in imports/<tenant_id>/<integration_id>/runs/...)
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------
insert into public.permissions (key, description, platform_only, sensitive) values
  ('camera:manage','Operate camera streams (force a stream reconnect)',false,false)
on conflict (key) do update set description = excluded.description, platform_only = excluded.platform_only, sensitive = excluded.sensitive;

create temporary table _matrix (role_key text, perm text) on commit drop;
-- roles that already operate cameras (camera:write) may force a reconnect
insert into _matrix select 'ops_engineer', unnest(array['camera:manage']);
insert into _matrix select 'dealer_admin', unnest(array['camera:manage']);
insert into _matrix select 'dealer_agent', unnest(array['camera:manage']);
insert into _matrix select 'technician', unnest(array['camera:manage']);
-- tenant_owner / tenant_admin receive every tenant-grantable permission (0012 rule)
insert into _matrix values ('tenant_owner','camera:manage'), ('tenant_admin','camera:manage');

insert into public.role_permissions (role_id, permission_key)
select r.id, m.perm from _matrix m join public.roles r on r.key = m.role_key and r.tenant_id is null
on conflict do nothing;

-- super_admin is covered by wm.grant_new_permission_to_super_admin(); re-assert anyway.
insert into public.role_permissions (role_id, permission_key)
select r.id, p.key from public.roles r cross join (values ('camera:manage')) p(key)
 where r.key = 'super_admin' and r.tenant_id is null
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Dealer leads (pre-sales pipeline of a channel partner)
-- ---------------------------------------------------------------------------
create table if not exists public.dealer_leads (
  id                   uuid primary key default gen_random_uuid(),
  dealer_id            uuid not null references public.dealers(id) on delete cascade,
  business_name        text not null check (length(btrim(business_name)) between 2 and 200),
  contact_name         text check (contact_name is null or length(contact_name) <= 200),
  phone_e164           text check (wm.is_e164(phone_e164)),
  email                text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  city                 text check (city is null or length(city) <= 100),
  state_code           text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  vertical             text not null default 'jewellery' check (vertical in ('jewellery','logistics','other')),
  est_sites            integer check (est_sites is null or est_sites between 0 and 10000),
  est_cameras          integer check (est_cameras is null or est_cameras between 0 and 100000),
  status               text not null default 'new' check (status in ('new','contacted','qualified','proposal','won','lost')),
  source               text not null default 'other' check (source in ('referral','walk_in','website','event','cold_call','other')),
  notes                text check (notes is null or length(notes) <= 4000),
  lost_reason          text check (lost_reason is null or length(lost_reason) <= 1000),
  next_follow_up_at    timestamptz,
  converted_tenant_id  uuid,                  -- informational link (no FK: tenant deletion must not depend on CRM rows)
  assigned_to          uuid references public.profiles(id) on delete set null,
  created_by           uuid references public.profiles(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  deleted_at           timestamptz,
  constraint dealer_leads_contact check (phone_e164 is not null or email is not null),
  constraint dealer_leads_lost_reason check (status <> 'lost' or lost_reason is not null)
);
comment on table public.dealer_leads is 'Dealer (channel partner) sales leads. Visible to the owning dealer (dealer:read) and platform staff; contact data is business contact information.';
create index if not exists dealer_leads_dealer_idx on public.dealer_leads (dealer_id, status, created_at desc) where deleted_at is null;
create index if not exists dealer_leads_follow_up_idx on public.dealer_leads (next_follow_up_at) where deleted_at is null and status not in ('won','lost');
create index if not exists dealer_leads_converted_idx on public.dealer_leads (converted_tenant_id) where converted_tenant_id is not null;
create index if not exists dealer_leads_assigned_idx on public.dealer_leads (assigned_to) where assigned_to is not null;
create index if not exists dealer_leads_created_by_idx on public.dealer_leads (created_by) where created_by is not null;

do $$
begin
  if not exists (select 1 from pg_trigger where tgname = 'trg_public_dealer_leads_updated_at') then
    perform wm.add_updated_at_trigger('public.dealer_leads');
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'trg_dealer_leads_audit') then
    create trigger trg_dealer_leads_audit after insert or update or delete on public.dealer_leads
      for each row execute function wm.audit_row_change();
  end if;
end $$;

alter table public.dealer_leads enable row level security;
revoke all on public.dealer_leads from anon;
drop policy if exists dealer_leads_select on public.dealer_leads;
create policy dealer_leads_select on public.dealer_leads for select to authenticated
  using (deleted_at is null and ((select wm.has_global('dealer:read')) or dealer_id = any ((select wm.dealers_with('dealer:read'))::uuid[])));
drop policy if exists dealer_leads_insert on public.dealer_leads;
create policy dealer_leads_insert on public.dealer_leads for insert to authenticated
  with check ((select wm.has_global('dealer:write')) or dealer_id = any ((select wm.dealers_with('dealer:write'))::uuid[]));
drop policy if exists dealer_leads_update on public.dealer_leads;
create policy dealer_leads_update on public.dealer_leads for update to authenticated
  using ((select wm.has_global('dealer:write')) or dealer_id = any ((select wm.dealers_with('dealer:write'))::uuid[]))
  with check ((select wm.has_global('dealer:write')) or dealer_id = any ((select wm.dealers_with('dealer:write'))::uuid[]));
-- no DELETE policy: leads are soft-deleted (deleted_at) so the pipeline history stays auditable.

-- ---------------------------------------------------------------------------
-- 3. Generated PDFs (gateway renders, stores in a bucket, records sha256)
-- ---------------------------------------------------------------------------
alter table public.invoices add column if not exists pdf_sha256 text check (pdf_sha256 is null or pdf_sha256 ~ '^[0-9a-f]{64}$');
alter table public.evidence_packs add column if not exists pdf_sha256 text check (pdf_sha256 is null or pdf_sha256 ~ '^[0-9a-f]{64}$');
alter table public.data_requests add column if not exists certificate_pdf_key text check (certificate_pdf_key is null or starts_with(certificate_pdf_key, tenant_id::text || '/'));
alter table public.data_requests add column if not exists certificate_pdf_sha256 text check (certificate_pdf_sha256 is null or certificate_pdf_sha256 ~ '^[0-9a-f]{64}$');

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'invoices_pdf_key_tenant_prefix') then
    alter table public.invoices add constraint invoices_pdf_key_tenant_prefix
      check (pdf_storage_key is null or starts_with(pdf_storage_key, tenant_id::text || '/'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 4. Storage: invoice PDFs live in exports/<tenant_id>/invoices/<invoice_id>.pdf
-- ---------------------------------------------------------------------------
drop policy if exists wm_exports_invoices_read on storage.objects;
create policy wm_exports_invoices_read on storage.objects for select to authenticated
  using (bucket_id = 'exports' and wm.path_uuid(name, 1) is not null and wm.path_seg(name, 2) = 'invoices'
         and (wm.has_global('billing:read') or wm.path_uuid(name, 1) = any (wm.tenants_with('billing:read'))));

-- ---------------------------------------------------------------------------
-- 5. Integration run retries
-- ---------------------------------------------------------------------------
alter table public.integration_runs add column if not exists retry_of uuid;
create index if not exists integration_runs_retry_idx on public.integration_runs (retry_of) where retry_of is not null;

-- ---------------------------------------------------------------------------
-- 6. Manual tenant status (super_admin): suspended / read-only / closed with a
--    reason. While status_override is set the P11 billing sweep leaves the
--    tenant alone; setting the tenant active clears it.
-- ---------------------------------------------------------------------------
alter table public.tenants add column if not exists status_override boolean not null default false;
alter table public.tenants add column if not exists status_reason text check (status_reason is null or length(status_reason) between 3 and 1000);
alter table public.tenants add column if not exists status_changed_at timestamptz;
alter table public.tenants add column if not exists status_changed_by uuid references public.profiles(id) on delete set null;
create index if not exists tenants_status_changed_by_idx on public.tenants (status_changed_by) where status_changed_by is not null;
