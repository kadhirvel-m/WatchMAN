-- =============================================================================
-- WatchMAN 0002 — tenancy (dealers, tenants, sites, profiles) and RBAC tables
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Dealers (channel partners) and tenants (customers)
-- ---------------------------------------------------------------------------
create table public.dealers (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null check (length(btrim(name)) between 2 and 200),
  legal_name          text,
  gstin               text check (wm.is_gstin(gstin)),
  pan                 text check (pan is null or pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'),
  contact_email       text check (contact_email is null or contact_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  contact_phone_e164  text check (wm.is_e164(contact_phone_e164)),
  default_commission_bps integer not null default 2000 check (default_commission_bps between 0 and 10000),
  status              text not null default 'active' check (status in ('active','suspended','terminated')),
  state_code          text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  metadata            jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz
);
comment on table public.dealers is 'Channel partners / resellers (white-label). Commission in basis points (2000 = 20%).';

create table public.tenants (
  id                  uuid primary key default gen_random_uuid(),
  slug                text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name                text not null check (length(btrim(name)) between 2 and 200),
  legal_name          text,
  vertical            public.vertical not null,
  status              public.tenant_status not null default 'onboarding',
  timezone            text not null default 'Asia/Kolkata',
  default_locale      public.locale not null default 'ta',
  gstin               text check (wm.is_gstin(gstin)),
  billing_email       text check (billing_email is null or billing_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  billing_address     jsonb not null default '{}'::jsonb,
  state_code          text check (state_code is null or state_code ~ '^[0-9]{2}$'),
  data_region         text not null default 'IN' check (data_region = 'IN'),
  shadow_mode_until   timestamptz,
  grace_until         timestamptz,
  read_only_since     timestamptz,
  paused_since        timestamptz,
  settings            jsonb not null default '{}'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz,
  constraint tenants_timezone_valid check (timezone ~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$')
);
comment on table public.tenants is 'Customer organisations. status drives P11 (grace -> read_only -> paused); data is never deleted before retention.';
create index tenants_status_idx on public.tenants (status) where deleted_at is null;
create index tenants_name_trgm on public.tenants using gin (name extensions.gin_trgm_ops);

create table public.dealer_tenants (
  id              uuid primary key default gen_random_uuid(),
  dealer_id       uuid not null references public.dealers(id) on delete restrict,
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  commission_bps  integer check (commission_bps between 0 and 10000),
  started_at      timestamptz not null default now(),
  ended_at        timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint dealer_tenants_period check (ended_at is null or ended_at > started_at)
);
-- a tenant has at most one active dealer at a time
create unique index dealer_tenants_one_active on public.dealer_tenants (tenant_id) where ended_at is null;
create index dealer_tenants_dealer_idx on public.dealer_tenants (dealer_id) where ended_at is null;

-- ---------------------------------------------------------------------------
-- Profiles (1:1 with auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id                  uuid primary key references auth.users(id) on delete cascade,
  full_name           text check (full_name is null or length(full_name) <= 200),
  email               text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone_e164          text check (wm.is_e164(phone_e164)),
  locale              public.locale not null default 'ta',
  timezone            text not null default 'Asia/Kolkata',
  avatar_path         text,
  is_platform_staff   boolean not null default false,
  mfa_required        boolean not null default false,
  whatsapp_opt_in_at  timestamptz,
  whatsapp_opted_out_at timestamptz,
  phone_invalid_at    timestamptz,
  last_seen_at        timestamptz,
  disabled_at         timestamptz,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  deleted_at          timestamptz
);
comment on column public.profiles.phone_e164 is 'E.164; never log in full — use wm.mask_phone(). Exposed to other users only via public.profiles_directory (masked).';
create unique index profiles_phone_uniq on public.profiles (phone_e164) where phone_e164 is not null and deleted_at is null;

-- create a profile automatically for new auth users
create or replace function wm.handle_new_auth_user() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, email, phone_e164, full_name)
  values (
    new.id,
    new.email,
    case when new.phone is null or new.phone = '' then null
         when left(new.phone, 1) = '+' then new.phone
         else '+' || new.phone end,
    nullif(new.raw_user_meta_data ->> 'full_name', '')
  )
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function wm.handle_new_auth_user();

-- ---------------------------------------------------------------------------
-- Sites (shop / warehouse / yard)
-- ---------------------------------------------------------------------------
create table public.sites (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  code              text not null check (code ~ '^[A-Za-z0-9_-]{1,32}$'),
  name              text not null check (length(btrim(name)) between 1 and 200),
  kind              text not null default 'shop' check (kind in ('shop','showroom','warehouse','yard','hub','office','workshop')),
  address           jsonb not null default '{}'::jsonb,
  latitude          double precision check (latitude between -90 and 90),
  longitude         double precision check (longitude between -180 and 180),
  timezone          text not null default 'Asia/Kolkata',
  business_hours    jsonb not null default '{}'::jsonb,
  connection_mode   text not null default 'connector' check (connection_mode in ('connector','port_forward','direct_fibre')),
  upload_mbps_tested numeric(6,2) check (upload_mbps_tested >= 0),
  risk_ack_signed_at timestamptz,
  shadow_mode_until timestamptz,
  status            text not null default 'onboarding' check (status in ('onboarding','shadow','active','paused','decommissioned')),
  config_version    bigint not null default 1,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  deleted_at        timestamptz,
  unique (tenant_id, code),
  unique (tenant_id, id),
  -- port forwarding (option B) is only allowed with a signed risk acknowledgement
  constraint sites_port_forward_ack check (connection_mode <> 'port_forward' or risk_ack_signed_at is not null)
);
create index sites_tenant_idx on public.sites (tenant_id) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- RBAC: permissions, roles, role_permissions, memberships
-- ---------------------------------------------------------------------------
create table public.permissions (
  key           text primary key check (key ~ '^[a-z_]+:[a-z_]+$'),
  resource      text generated always as (split_part(key, ':', 1)) stored,
  action        text generated always as (split_part(key, ':', 2)) stored,
  description   text not null,
  platform_only boolean not null default false,  -- may not be granted by tenant custom roles
  sensitive     boolean not null default false,  -- access is audited (clips, PII, credentials)
  created_at    timestamptz not null default now()
);
comment on table public.permissions is 'Fine-grained resource:action permissions. Read actions (":read") granted at site scope also apply to tenant-level rows of that tenant.';

create table public.roles (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid references public.tenants(id) on delete cascade,  -- null = system role
  key           text not null check (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  name          text not null,
  description   text,
  is_system     boolean not null default false,
  allowed_scopes public.scope_type[] not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  deleted_at    timestamptz,
  constraint roles_system_has_no_tenant check ((is_system and tenant_id is null) or (not is_system and tenant_id is not null)),
  constraint roles_custom_scopes check (is_system or allowed_scopes <@ array['tenant','site']::public.scope_type[]),
  constraint roles_scopes_nonempty check (cardinality(allowed_scopes) > 0)
);
create unique index roles_system_key_uniq on public.roles (key) where tenant_id is null;
create unique index roles_tenant_key_uniq on public.roles (tenant_id, key) where tenant_id is not null;

create table public.role_permissions (
  role_id         uuid not null references public.roles(id) on delete cascade,
  permission_key  text not null references public.permissions(key) on delete cascade,
  created_at      timestamptz not null default now(),
  primary key (role_id, permission_key)
);
create index role_permissions_perm_idx on public.role_permissions (permission_key);

create table public.memberships (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  role_id     uuid not null references public.roles(id) on delete cascade,
  scope_type  public.scope_type not null,
  dealer_id   uuid references public.dealers(id) on delete cascade,
  tenant_id   uuid references public.tenants(id) on delete cascade,
  site_id     uuid,
  granted_by  uuid references public.profiles(id) on delete set null,
  expires_at  timestamptz,
  revoked_at  timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  -- scope columns must match scope_type exactly
  constraint memberships_scope_shape check (
    (scope_type = 'global' and dealer_id is null and tenant_id is null and site_id is null) or
    (scope_type = 'dealer' and dealer_id is not null and tenant_id is null and site_id is null) or
    (scope_type = 'tenant' and dealer_id is null and tenant_id is not null and site_id is null) or
    (scope_type = 'site'   and dealer_id is null and tenant_id is not null and site_id is not null)
  ),
  constraint memberships_site_fk foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
comment on column public.memberships.tenant_id is 'Set for tenant and site scope (site scope: the site''s tenant, enforced by composite FK).';
create unique index memberships_uniq on public.memberships
  (user_id, role_id, scope_type, coalesce(dealer_id, tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where revoked_at is null;
create index memberships_user_active_idx on public.memberships (user_id) include (role_id, scope_type, dealer_id, tenant_id, site_id, expires_at) where revoked_at is null;
create index memberships_tenant_idx on public.memberships (tenant_id) where revoked_at is null;
create index memberships_dealer_idx on public.memberships (dealer_id) where dealer_id is not null;
create index memberships_role_idx on public.memberships (role_id);

-- Custom roles: must belong to the membership's tenant and allow the scope.
create or replace function wm.check_membership_role() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r public.roles;
begin
  select * into r from public.roles where id = new.role_id;
  if r.deleted_at is not null then
    raise exception 'role % is deleted', r.key using errcode = 'check_violation';
  end if;
  if not (new.scope_type = any (r.allowed_scopes)) then
    raise exception 'role % cannot be granted at % scope', r.key, new.scope_type using errcode = 'check_violation';
  end if;
  if r.tenant_id is not null and r.tenant_id is distinct from new.tenant_id then
    raise exception 'custom role % belongs to another tenant', r.key using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trg_memberships_role_check before insert or update of role_id, scope_type, tenant_id on public.memberships
  for each row execute function wm.check_membership_role();

-- Custom (tenant) roles may never carry platform-only permissions.
create or replace function wm.check_role_permission() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_tenant uuid; v_platform boolean;
begin
  select tenant_id into v_tenant from public.roles where id = new.role_id;
  select platform_only into v_platform from public.permissions where key = new.permission_key;
  if v_tenant is not null and v_platform then
    raise exception 'permission % is platform-only and cannot be added to a tenant custom role', new.permission_key
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end $$;
create trigger trg_role_permissions_check before insert or update on public.role_permissions
  for each row execute function wm.check_role_permission();

select wm.add_updated_at_trigger(t) from unnest(array[
  'public.dealers','public.tenants','public.dealer_tenants','public.profiles','public.sites','public.roles','public.memberships'
]::regclass[]) t;
