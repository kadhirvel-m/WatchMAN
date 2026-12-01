-- =============================================================================
-- WatchMAN 0003 — RBAC helper functions (security definer, stable)
--
-- Semantics (see docs/enterprise/rbac.md):
--   * global  scope  : grant applies to every tenant/site.
--   * dealer  scope  : grant applies to tenants currently linked to the dealer.
--   * tenant  scope  : grant applies to that tenant and all its sites.
--   * site    scope  : grant applies to rows of that site; additionally ":read"
--                      permissions apply to tenant-level rows (site_id IS NULL)
--                      of the site's tenant (e.g. tenant-wide rule defaults).
--   * Tenants in read_only / paused / cancelled status lose every non-read
--     permission except billing, payment, data-request, support and alert-ack
--     (P11: customers can still pay, exercise DPDP rights and ack alerts).
--   * Expired / revoked memberships, disabled profiles and deleted roles grant
--     nothing.
-- RLS policies use the array helpers wrapped in (select ...) so they are
-- evaluated once per statement (initPlan), not once per row.
-- =============================================================================

create or replace function wm.perm_is_read(p_perm text) returns boolean
language sql immutable parallel safe as $$
  select split_part(p_perm, ':', 2) in ('read','list')
$$;

-- permissions that stay usable while a tenant is read_only/paused (P11)
create or replace function wm.perm_allowed_when_frozen(p_perm text) returns boolean
language sql immutable parallel safe as $$
  select wm.perm_is_read(p_perm)
      or split_part(p_perm, ':', 1) in ('billing','payment','invoice','data_request','support_ticket','notification')
      or p_perm in ('alert:ack','assistant:use')
$$;

-- All active grants of p_perm for the current user.
create or replace function wm.my_grants(p_perm text)
returns table (scope_type public.scope_type, dealer_id uuid, tenant_id uuid, site_id uuid)
language sql stable security definer set search_path = '' as $$
  select m.scope_type, m.dealer_id, m.tenant_id, m.site_id
  from public.memberships m
  join public.role_permissions rp on rp.role_id = m.role_id and rp.permission_key = p_perm
  join public.roles r            on r.id = m.role_id and r.deleted_at is null
  join public.profiles pr        on pr.id = m.user_id and pr.disabled_at is null and pr.deleted_at is null
  where m.user_id = (select auth.uid())
    and m.revoked_at is null
    and (m.expires_at is null or m.expires_at > now())
$$;

create or replace function wm.has_global(p_perm text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from wm.my_grants(p_perm) g where g.scope_type = 'global')
$$;

-- Tenants where the user holds p_perm at tenant or dealer scope (global excluded:
-- use wm.has_global). Frozen tenants are excluded for write permissions.
create or replace function wm.tenants_with(p_perm text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct x.tid), '{}'::uuid[])
  from (
    select g.tenant_id as tid from wm.my_grants(p_perm) g where g.scope_type = 'tenant'
    union
    select dt.tenant_id from wm.my_grants(p_perm) g
      join public.dealer_tenants dt on dt.dealer_id = g.dealer_id and dt.ended_at is null
     where g.scope_type = 'dealer'
  ) x
  join public.tenants t on t.id = x.tid and t.deleted_at is null
  where wm.perm_allowed_when_frozen(p_perm) or t.status not in ('read_only','paused','cancelled')
$$;

-- Sites where the user holds p_perm at site scope.
create or replace function wm.sites_with(p_perm text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct g.site_id), '{}'::uuid[])
  from wm.my_grants(p_perm) g
  join public.tenants t on t.id = g.tenant_id and t.deleted_at is null
  where g.scope_type = 'site'
    and (wm.perm_allowed_when_frozen(p_perm) or t.status not in ('read_only','paused','cancelled'))
$$;

-- Tenants of site-scoped grants; only meaningful for read permissions
-- (lets a site manager read tenant-level rows such as tenant-wide defaults).
create or replace function wm.site_tenants_with(p_perm text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select case when wm.perm_is_read(p_perm) then
    (select coalesce(array_agg(distinct g.tenant_id), '{}'::uuid[]) from wm.my_grants(p_perm) g where g.scope_type = 'site')
  else '{}'::uuid[] end
$$;

-- Scalar check used by the gateway/web and by simple policies.
create or replace function wm.has_permission(p_perm text, p_tenant_id uuid default null, p_site_id uuid default null)
returns boolean
language sql stable security definer set search_path = '' as $$
  select
    (select auth.uid()) is not null and (
      wm.has_global(p_perm)
      or (p_tenant_id is not null and p_tenant_id = any (wm.tenants_with(p_perm)))
      or (p_site_id is not null and p_site_id = any (wm.sites_with(p_perm))
          and exists (select 1 from public.sites s where s.id = p_site_id and s.tenant_id = p_tenant_id))
      or (p_site_id is null and p_tenant_id is not null and p_tenant_id = any (wm.site_tenants_with(p_perm)))
    )
$$;
comment on function wm.has_permission(text, uuid, uuid) is
  'True when auth.uid() holds permission p_perm for (tenant, site). Pass p_site_id for site-bound rows. Platform/global check: wm.has_permission(perm) with no tenant.';

-- Dealer-level check (dealer portal objects: dealers, commissions).
create or replace function wm.has_dealer_permission(p_perm text, p_dealer_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select wm.has_global(p_perm)
      or exists (select 1 from wm.my_grants(p_perm) g where g.scope_type = 'dealer' and g.dealer_id = p_dealer_id)
$$;

create or replace function wm.dealers_with(p_perm text) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct g.dealer_id), '{}'::uuid[]) from wm.my_grants(p_perm) g where g.scope_type = 'dealer'
$$;

-- Any tenant the user belongs to (any active membership touching it).
create or replace function wm.my_tenant_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct x.tid), '{}'::uuid[]) from (
    select m.tenant_id as tid from public.memberships m
     where m.user_id = (select auth.uid()) and m.revoked_at is null
       and (m.expires_at is null or m.expires_at > now()) and m.tenant_id is not null
    union
    select dt.tenant_id from public.memberships m
      join public.dealer_tenants dt on dt.dealer_id = m.dealer_id and dt.ended_at is null
     where m.user_id = (select auth.uid()) and m.revoked_at is null
       and (m.expires_at is null or m.expires_at > now()) and m.scope_type = 'dealer'
  ) x
$$;

create or replace function wm.is_platform_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
                  where m.user_id = (select auth.uid()) and m.scope_type = 'global'
                    and m.revoked_at is null and (m.expires_at is null or m.expires_at > now()))
$$;

-- Effective permissions of the current user for a scope (used by web UI to
-- render menus; the API still re-checks every action).
create or replace function wm.my_permissions(p_tenant_id uuid default null, p_site_id uuid default null)
returns setof text
language sql stable security definer set search_path = '' as $$
  select p.key from public.permissions p
   where wm.has_permission(p.key, p_tenant_id, p_site_id)
   order by p.key
$$;

-- ---------------------------------------------------------------------------
-- Privilege-escalation guard for memberships written by end users.
-- (Service role / migrations have no auth.uid() and are trusted.)
-- ---------------------------------------------------------------------------
create or replace function wm.check_membership_grant() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_missing text;
  rec public.memberships;
begin
  if v_uid is null then
    return coalesce(new, old);
  end if;
  rec := coalesce(new, old);

  if rec.scope_type = 'global' and not wm.has_global('member:manage') then
    raise exception 'only platform administrators may grant global roles' using errcode = 'insufficient_privilege';
  elsif rec.scope_type = 'dealer' and not wm.has_dealer_permission('member:manage', rec.dealer_id) then
    raise exception 'not allowed to manage dealer memberships' using errcode = 'insufficient_privilege';
  elsif rec.scope_type in ('tenant','site') and not wm.has_permission('member:manage', rec.tenant_id, rec.site_id) then
    raise exception 'not allowed to manage memberships for this tenant/site' using errcode = 'insufficient_privilege';
  end if;

  if tg_op <> 'DELETE' then
    if new.user_id = v_uid and not wm.has_global('member:manage') then
      raise exception 'users cannot change their own memberships' using errcode = 'insufficient_privilege';
    end if;
    -- granter must hold every permission of the role at that scope (no escalation)
    select string_agg(rp.permission_key, ', ') into v_missing
      from public.role_permissions rp
     where rp.role_id = new.role_id
       and not case new.scope_type
             when 'global' then wm.has_global(rp.permission_key)
             when 'dealer' then wm.has_dealer_permission(rp.permission_key, new.dealer_id)
             else wm.has_permission(rp.permission_key, new.tenant_id, new.site_id) end;
    if v_missing is not null then
      raise exception 'cannot grant a role with permissions you do not hold: %', v_missing using errcode = 'insufficient_privilege';
    end if;
    new.granted_by := coalesce(new.granted_by, v_uid);
  end if;
  return coalesce(new, old);
end $$;

create trigger trg_memberships_grant_guard
  before insert or update or delete on public.memberships
  for each row execute function wm.check_membership_grant();

-- Same guard for editing permissions of a tenant custom role.
create or replace function wm.check_role_permission_grant() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := (select auth.uid()); v_tenant uuid; rec public.role_permissions;
begin
  if v_uid is null then return coalesce(new, old); end if;
  rec := coalesce(new, old);
  select tenant_id into v_tenant from public.roles where id = rec.role_id;
  if v_tenant is null then
    if not wm.has_global('role:manage') then
      raise exception 'system roles can only be changed by platform administrators' using errcode = 'insufficient_privilege';
    end if;
  elsif not wm.has_permission('role:manage', v_tenant) or not wm.has_permission(rec.permission_key, v_tenant) then
    raise exception 'not allowed to grant % in a custom role', rec.permission_key using errcode = 'insufficient_privilege';
  end if;
  return coalesce(new, old);
end $$;
create trigger trg_role_permissions_grant_guard
  before insert or update or delete on public.role_permissions
  for each row execute function wm.check_role_permission_grant();

revoke all on all functions in schema wm from public;
grant execute on function
  wm.perm_is_read(text), wm.perm_allowed_when_frozen(text), wm.my_grants(text), wm.has_global(text),
  wm.tenants_with(text), wm.sites_with(text), wm.site_tenants_with(text),
  wm.has_permission(text, uuid, uuid), wm.has_dealer_permission(text, uuid), wm.dealers_with(text),
  wm.my_tenant_ids(), wm.is_platform_staff(), wm.my_permissions(uuid, uuid),
  wm.mask_phone(text), wm.is_e164(text), wm.is_gstin(text), wm.uuid_v7()
to authenticated, service_role;
