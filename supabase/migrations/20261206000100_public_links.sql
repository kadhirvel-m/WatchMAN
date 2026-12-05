-- =============================================================================
-- Migration 20261206000100 (contract v1.2.2): public link completion.
--   * invitations: a previewable invitation record per invite (GET /public/invitations/{token}).
--     The gateway stores sha256(token) only; the token is HMAC-signed, kind-bound and expiring.
--     State is derived: revoked (revoked_at or the granted membership is gone/revoked), accepted
--     (accepted_at), expired (expires_at <= now()), else valid.
--   * data_request_type gains 'withdraw_consent' (public signage intake + console).
--   * data_requests.declared_subject_type: what the requester said they are on the public form
--     (visitor | customer | staff | vendor | other); subject_type keeps its identity semantics.
-- =============================================================================

alter type public.data_request_type add value if not exists 'withdraw_consent';

alter table public.data_requests add column if not exists declared_subject_type text
  check (declared_subject_type is null or declared_subject_type in ('visitor','customer','staff','vendor','other'));
comment on column public.data_requests.declared_subject_type is
  'Public intake (POST /public/privacy-requests subject_type): what the requester declared; not verified.';

create table if not exists public.invitations (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  site_id        uuid,
  user_id        uuid not null references public.profiles(id) on delete cascade,
  membership_id  uuid references public.memberships(id) on delete set null,
  role_key       text not null check (role_key ~ '^[a-z][a-z0-9_]{1,62}$'),
  scope_type     text not null check (scope_type in ('tenant','site')),
  invited_by     uuid references public.profiles(id) on delete set null,
  locale         public.locale,
  token_hash     text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at     timestamptz not null,
  accepted_at    timestamptz,
  revoked_at     timestamptz,
  created_at     timestamptz not null default now(),
  constraint invitations_window check (expires_at > created_at and expires_at - created_at <= interval '30 days'),
  constraint invitations_scope check ((scope_type = 'site') = (site_id is not null)),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index if not exists invitations_tenant_idx on public.invitations (tenant_id, created_at desc);
create index if not exists invitations_user_idx on public.invitations (user_id);
create index if not exists invitations_site_idx on public.invitations (site_id) where site_id is not null;
create index if not exists invitations_membership_idx on public.invitations (membership_id) where membership_id is not null;
create index if not exists invitations_invited_by_idx on public.invitations (invited_by) where invited_by is not null;
comment on table public.invitations is
  'Pending/sent invitations (preview for GET /public/invitations/{token}); token_hash = sha256 of the signed link token.';

alter table public.invitations enable row level security;
revoke all on public.invitations from anon;
drop policy if exists invitations_select on public.invitations;
drop policy if exists invitations_insert on public.invitations;
drop policy if exists invitations_update on public.invitations;
drop policy if exists invitations_delete on public.invitations;
-- members managers see their tenant's invitations; writes go through the gateway (service role)
select wm._std_policies('invitations', 'member:read', null, null);
-- the bearer secret's hash is never readable by clients: column-level select without token_hash
revoke all on public.invitations from authenticated;
grant select (id, tenant_id, site_id, user_id, membership_id, role_key, scope_type, invited_by, locale, expires_at, accepted_at, revoked_at, created_at)
  on public.invitations to authenticated;
