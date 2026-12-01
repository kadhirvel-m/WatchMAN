-- =============================================================================
-- WatchMAN 0009 — audit log (append-only, partitioned), API keys, token
-- revocation, idempotency, feature flags, emergency states, maintenance
-- windows, AI provider configs + usage, conversations + chat (partitioned),
-- incidents, support tickets, reports
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Audit log: append-only, monthly partitions, per-row content hash.
-- tenant_id intentionally has no FK: audit records outlive tenant erasure.
-- details must never contain secrets, full phone numbers or embeddings.
-- ---------------------------------------------------------------------------
create table public.audit_logs (
  id             uuid not null default wm.uuid_v7(),
  occurred_at    timestamptz not null default now(),
  tenant_id      uuid,
  site_id        uuid,
  actor_id       uuid,
  actor_type     text not null default 'user' check (actor_type in ('user','service','api_key','system','support_impersonation')),
  actor_ip       inet,
  user_agent     text,
  action         text not null check (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  resource_type  text not null,
  resource_id    text,
  details        jsonb not null default '{}'::jsonb,
  request_id     text,
  trace_id       text,
  row_hash       text,
  primary key (id, occurred_at)
) partition by range (occurred_at);
comment on table public.audit_logs is 'Immutable audit trail (P08). UPDATE/DELETE/TRUNCATE are blocked by trigger; old partitions dropped only via wm.drop_old_partitions.';
create index audit_logs_time_brin on public.audit_logs using brin (occurred_at);
create index audit_logs_tenant_time on public.audit_logs (tenant_id, occurred_at desc);
create index audit_logs_actor_time on public.audit_logs (actor_id, occurred_at desc);
create index audit_logs_resource on public.audit_logs (resource_type, resource_id);
create index audit_logs_details_gin on public.audit_logs using gin (details jsonb_path_ops);
create table public.audit_logs_default partition of public.audit_logs default;
select wm.ensure_monthly_partitions('public.audit_logs'::regclass, 2, 6);

create or replace function wm.audit_logs_before_insert() returns trigger
language plpgsql as $$
begin
  new.occurred_at := coalesce(new.occurred_at, now());
  new.row_hash := encode(extensions.digest(
     concat_ws('|', new.id, new.occurred_at, new.tenant_id, new.actor_id, new.actor_type, new.action,
               new.resource_type, new.resource_id, new.details::text), 'sha256'), 'hex');
  return new;
end $$;
create trigger trg_audit_logs_hash before insert on public.audit_logs for each row execute function wm.audit_logs_before_insert();

create or replace function wm.audit_logs_block_mutation() returns trigger
language plpgsql as $$
begin
  if current_setting('wm.partition_maintenance', true) = 'on'
     and current_user not in ('authenticated','anon','service_role') then
    return coalesce(old, new);   -- internal partition maintenance only
  end if;
  raise exception 'audit_logs is append-only (% blocked)', tg_op using errcode = 'insufficient_privilege';
end $$;
create trigger trg_audit_logs_no_update before update or delete on public.audit_logs
  for each row execute function wm.audit_logs_block_mutation();
create trigger trg_audit_logs_no_truncate before truncate on public.audit_logs
  for each statement execute function wm.audit_logs_block_mutation();

-- Generic row-change auditor for security-relevant tables. Records changed
-- column NAMES (not values) for updates, never secret columns.
create or replace function wm.audit_row_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb := to_jsonb(coalesce(new, old));
  o jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_actor uuid := (select auth.uid());
begin
  if tg_op = 'UPDATE' then
    select array_agg(k order by k) into v_changed
      from jsonb_object_keys(r) k
     where k not in ('updated_at') and (r -> k) is distinct from (o -> k);
    if v_changed is null then return new; end if;
  end if;
  insert into public.audit_logs (tenant_id, site_id, actor_id, actor_type, action, resource_type, resource_id, details)
  values (
    case when tg_table_name = 'tenants' then (r ->> 'id')::uuid else nullif(r ->> 'tenant_id', '')::uuid end,
    case when tg_table_name = 'sites' then (r ->> 'id')::uuid else nullif(r ->> 'site_id', '')::uuid end,
    v_actor,
    case when v_actor is null then 'service' else 'user' end,
    tg_table_name || '.' || lower(tg_op),
    tg_table_name,
    coalesce(r ->> 'id', r ->> 'key', r ->> 'role_id'),
    jsonb_strip_nulls(jsonb_build_object(
      'changed', to_jsonb(v_changed),
      'scope_type', r ->> 'scope_type',
      'role_id', r ->> 'role_id',
      'user_id', r ->> 'user_id',
      'permission_key', r ->> 'permission_key',
      'status', r ->> 'status',
      'action', r ->> 'action',
      'enabled', r -> 'enabled'))
  );
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------------------
-- API keys (P06): only a hash is stored; scopes are permission keys.
-- ---------------------------------------------------------------------------
create table public.api_keys (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  name          text not null check (length(btrim(name)) between 1 and 100),
  prefix        text not null check (prefix ~ '^wm_(live|test)_[A-Za-z0-9]{6,12}$'),
  key_hash      text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),   -- HMAC-SHA256(pepper, key) computed by gateway
  scopes        text[] not null check (cardinality(scopes) between 1 and 64),
  site_ids      uuid[],                                                    -- optional restriction
  allowed_cidrs cidr[],
  created_by    uuid references public.profiles(id) on delete set null,
  expires_at    timestamptz not null,
  last_used_at  timestamptz,
  last_used_ip  inet,
  revoked_at    timestamptz,
  revoked_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint api_keys_max_ttl check (expires_at <= created_at + interval '366 days')
);
create index api_keys_tenant_idx on public.api_keys (tenant_id) where revoked_at is null;

create or replace function wm.check_api_key_scopes() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_bad text;
begin
  select string_agg(s, ', ') into v_bad from unnest(new.scopes) s
   where not exists (select 1 from public.permissions p where p.key = s and not p.platform_only);
  if v_bad is not null then
    raise exception 'invalid or platform-only api key scopes: %', v_bad using errcode = 'check_violation';
  end if;
  if (select auth.uid()) is not null then
    select string_agg(s, ', ') into v_bad from unnest(new.scopes) s where not wm.has_permission(s, new.tenant_id);
    if v_bad is not null then
      raise exception 'cannot create an api key with scopes you do not hold: %', v_bad using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end $$;
create trigger trg_api_keys_scopes before insert or update of scopes on public.api_keys
  for each row execute function wm.check_api_key_scopes();

-- service_role: resolve an API key hash to its tenant + scopes (gateway auth path)
create or replace function wm.resolve_api_key(p_key_hash text)
returns table (api_key_id uuid, tenant_id uuid, scopes text[], site_ids uuid[], allowed_cidrs cidr[])
language sql stable security definer set search_path = '' as $$
  select k.id, k.tenant_id, k.scopes, k.site_ids, k.allowed_cidrs
    from public.api_keys k join public.tenants t on t.id = k.tenant_id and t.deleted_at is null
   where k.key_hash = p_key_hash and k.revoked_at is null and k.expires_at > now()
$$;
revoke all on function wm.resolve_api_key(text) from public;
grant execute on function wm.resolve_api_key(text) to service_role;

-- JWT revocation list (P06): checked by gateway on each request (cached).
create table public.token_revocations (
  jti         text primary key,
  user_id     uuid references public.profiles(id) on delete cascade,
  reason      text,
  revoked_by  uuid references public.profiles(id) on delete set null,
  revoked_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index token_revocations_expiry on public.token_revocations (expires_at);

-- Idempotency-Key storage for POST requests (contracts §4)
create table public.idempotency_keys (
  id              bigint generated always as identity primary key,
  tenant_id       uuid references public.tenants(id) on delete cascade,
  actor_id        uuid,
  key             text not null check (length(key) between 8 and 255),
  method          text not null,
  path            text not null,
  request_hash    text not null,
  response_status integer,
  response_body   jsonb,
  locked_until    timestamptz,
  created_at      timestamptz not null default now(),
  expires_at      timestamptz not null default now() + interval '24 hours'
);
create unique index idempotency_keys_uniq on public.idempotency_keys (coalesce(actor_id, '00000000-0000-0000-0000-000000000000'::uuid), key);
create index idempotency_keys_expiry on public.idempotency_keys (expires_at);

-- ---------------------------------------------------------------------------
-- Feature flags / kill switches (cached by services with short TTL)
-- ---------------------------------------------------------------------------
create table public.feature_flags (
  id              uuid primary key default gen_random_uuid(),
  key             text not null check (key ~ '^[a-z0-9_.-]{2,100}$'),
  tenant_id       uuid references public.tenants(id) on delete cascade,
  site_id         uuid,
  enabled         boolean not null default false,
  value           jsonb not null default 'null'::jsonb,
  rollout_percent integer not null default 100 check (rollout_percent between 0 and 100),
  description     text,
  is_kill_switch  boolean not null default false,
  expires_at      timestamptz,
  updated_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  constraint feature_flags_site_needs_tenant check (site_id is null or tenant_id is not null)
);
create unique index feature_flags_scope_uniq on public.feature_flags
  (key, coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- Effective flag: most specific (site > tenant > global) non-expired row wins.
create or replace function wm.flag_enabled(p_key text, p_tenant_id uuid default null, p_site_id uuid default null)
returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select f.enabled from public.feature_flags f
     where f.key = p_key and (f.expires_at is null or f.expires_at > now())
       and (f.tenant_id is null or f.tenant_id = p_tenant_id)
       and (f.site_id is null or f.site_id = p_site_id)
     order by (f.site_id is not null) desc, (f.tenant_id is not null) desc
     limit 1), false)
$$;

-- ---------------------------------------------------------------------------
-- Emergency states (mute / pause / force-escalate / lockdown / panic).
-- Always audited and always auto-expiring (max 72 h).
-- ---------------------------------------------------------------------------
create table public.emergency_states (
  id          uuid primary key default gen_random_uuid(),
  scope       text not null check (scope in ('global','tenant','site')),
  tenant_id   uuid references public.tenants(id) on delete cascade,
  site_id     uuid,
  action      public.emergency_action not null,
  reason      text not null check (length(btrim(reason)) between 3 and 1000),
  actor_id    uuid references public.profiles(id) on delete set null,
  source      text not null default 'web' check (source in ('web','mobile','whatsapp','api','system')),
  started_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  ended_at    timestamptz,
  ended_by    uuid references public.profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  constraint emergency_scope_shape check (
    (scope = 'global' and tenant_id is null and site_id is null) or
    (scope = 'tenant' and tenant_id is not null and site_id is null) or
    (scope = 'site'   and tenant_id is not null and site_id is not null)),
  constraint emergency_expiry check (expires_at > started_at and expires_at <= started_at + interval '72 hours')
);
create index emergency_states_active on public.emergency_states (tenant_id, site_id) where ended_at is null;

create or replace function wm.active_emergencies(p_tenant_id uuid, p_site_id uuid default null)
returns setof public.emergency_states
language sql stable security definer set search_path = '' as $$
  select * from public.emergency_states e
   where e.ended_at is null and e.expires_at > now() and e.started_at <= now()
     and (e.scope = 'global'
          or (e.scope = 'tenant' and e.tenant_id = p_tenant_id)
          or (e.scope = 'site' and e.tenant_id = p_tenant_id and e.site_id = p_site_id))
$$;

-- ---------------------------------------------------------------------------
-- Maintenance windows (N06): suppress alerts except critical safety
-- ---------------------------------------------------------------------------
create table public.maintenance_windows (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  site_id         uuid,
  camera_id       uuid,
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  reason          text not null,
  allow_critical  boolean not null default true,
  created_by      uuid references public.profiles(id) on delete set null,
  cancelled_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  foreign key (tenant_id, camera_id) references public.cameras (tenant_id, id) on delete cascade,
  constraint maintenance_window_order check (ends_at > starts_at and ends_at - starts_at <= interval '7 days'),
  constraint maintenance_camera_needs_site check (camera_id is null or site_id is not null)
);
create index maintenance_windows_active on public.maintenance_windows using gist (tenant_id, tstzrange(starts_at, ends_at)) where cancelled_at is null;

create or replace function wm.in_maintenance(p_tenant_id uuid, p_site_id uuid, p_camera_id uuid default null, p_at timestamptz default now())
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.maintenance_windows m
                  where m.tenant_id = p_tenant_id and m.cancelled_at is null
                    and p_at >= m.starts_at and p_at < m.ends_at
                    and (m.site_id is null or m.site_id = p_site_id)
                    and (m.camera_id is null or m.camera_id = p_camera_id))
$$;

-- ---------------------------------------------------------------------------
-- AI provider routing policy and usage metering (A01, A02)
--   chain: [{"provider":"vertex-gemini","model":"gemini-2.5-flash","region":"asia-south1","timeout_ms":8000},
--           {"provider":"anthropic","model":"claude-...","timeout_ms":10000}, {"provider":"vllm","model":"qwen3-vl"}]
-- ---------------------------------------------------------------------------
create table public.ai_provider_configs (
  id                   uuid primary key default gen_random_uuid(),
  tenant_id            uuid references public.tenants(id) on delete cascade,   -- null = platform default
  task                 public.ai_task not null,
  chain                jsonb not null check (jsonb_typeof(chain) = 'array' and jsonb_array_length(chain) between 1 and 8),
  daily_budget_paise   bigint check (daily_budget_paise >= 0),
  monthly_budget_paise bigint check (monthly_budget_paise >= 0),
  alert_at_percent     integer not null default 80 check (alert_at_percent between 1 and 100),
  degrade_to           jsonb,                           -- provider used once budget is exhausted (local model)
  pii_redaction        boolean not null default true,
  allow_cross_border   boolean not null default false,  -- data stays in India unless explicitly allowed
  credential_secret_id uuid,                            -- optional BYO provider key
  enabled              boolean not null default true,
  version              integer not null default 1,
  updated_by           uuid references public.profiles(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create unique index ai_provider_configs_scope_uniq on public.ai_provider_configs (coalesce(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), task);

create table public.ai_usage (
  id             bigint generated always as identity primary key,
  tenant_id      uuid references public.tenants(id) on delete cascade,
  task           public.ai_task not null,
  provider       text not null,
  model          text not null,
  request_id     text,
  event_id       uuid,
  status         text not null check (status in ('ok','error','timeout','fallback','budget_blocked','circuit_open')),
  fallback_from  text,
  input_tokens   integer not null default 0 check (input_tokens >= 0),
  output_tokens  integer not null default 0 check (output_tokens >= 0),
  images         integer not null default 0 check (images >= 0),
  audio_seconds  numeric(8,2) not null default 0 check (audio_seconds >= 0),
  latency_ms     integer check (latency_ms >= 0),
  cost_paise     numeric(14,4) not null default 0 check (cost_paise >= 0),
  at             timestamptz not null default now()
);
create index ai_usage_tenant_time on public.ai_usage (tenant_id, at desc);
create index ai_usage_time_brin on public.ai_usage using brin (at);
create unique index ai_usage_request_uniq on public.ai_usage (request_id, provider) where request_id is not null;

-- A02: spend so far today (Asia/Kolkata day) for budget enforcement
create or replace function wm.ai_spend_today_paise(p_tenant_id uuid) returns numeric
language sql stable security definer set search_path = '' as $$
  select coalesce(sum(cost_paise), 0) from public.ai_usage
   where tenant_id = p_tenant_id
     and at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata')
$$;

-- ---------------------------------------------------------------------------
-- Assistant conversations (WhatsApp / web / mobile) and messages (partitioned)
-- ---------------------------------------------------------------------------
create table public.conversations (
  id                     uuid primary key default gen_random_uuid(),
  tenant_id              uuid not null references public.tenants(id) on delete cascade,
  user_id                uuid references public.profiles(id) on delete set null,
  phone_e164             text check (wm.is_e164(phone_e164)),
  channel                text not null check (channel in ('whatsapp','web','mobile','mcp')),
  locale                 public.locale not null default 'ta',
  status                 text not null default 'open' check (status in ('open','closed','blocked')),
  wa_session_expires_at  timestamptz,           -- N02: 24 h customer-service window
  started_at             timestamptz not null default now(),
  last_message_at        timestamptz not null default now(),
  summary                text,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  unique (tenant_id, id)
);
create index conversations_user_idx on public.conversations (tenant_id, user_id, last_message_at desc);
create index conversations_phone_idx on public.conversations (tenant_id, phone_e164) where phone_e164 is not null;

create table public.chat_messages (
  id               uuid not null default wm.uuid_v7(),
  created_at       timestamptz not null default now(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  conversation_id  uuid not null,
  role             public.chat_role not null,
  type             text not null default 'text' check (type in ('text','audio','button','image','video','tool_call','tool_result')),
  wa_message_id    text,
  content          text,
  parts            jsonb not null default '[]'::jsonb,
  tool_calls       jsonb,
  cited_event_ids  uuid[] not null default '{}',   -- A04: answers cite event ids
  locale           public.locale,
  input_tokens     integer,
  output_tokens    integer,
  redacted_at      timestamptz,
  primary key (id, created_at),
  foreign key (tenant_id, conversation_id) references public.conversations (tenant_id, id) on delete cascade
) partition by range (created_at);
create unique index chat_messages_wa_uniq on public.chat_messages (tenant_id, wa_message_id, created_at) where wa_message_id is not null;
create index chat_messages_conv_time on public.chat_messages (conversation_id, created_at);
create index chat_messages_time_brin on public.chat_messages using brin (created_at);
create table public.chat_messages_default partition of public.chat_messages default;
select wm.ensure_monthly_partitions('public.chat_messages'::regclass, 2, 6);

-- ---------------------------------------------------------------------------
-- Incidents: platform incidents (status page, CERT-In 6 h) and customer
-- security cases (opened from "real incident" acks)
-- ---------------------------------------------------------------------------
create table public.incidents (
  id                   uuid primary key default gen_random_uuid(),
  kind                 text not null check (kind in ('platform','security_case')),
  tenant_id            uuid references public.tenants(id) on delete cascade,
  site_id              uuid,
  title                text not null,
  description          text,
  priority             public.priority not null default 'p3',
  status               public.incident_status not null default 'open',
  affected_services    text[] not null default '{}',
  affected_tenant_ids  uuid[] not null default '{}',
  alert_ids            uuid[] not null default '{}',
  commander_id         uuid references public.profiles(id) on delete set null,
  started_at           timestamptz not null default now(),
  detected_at          timestamptz not null default now(),
  resolved_at          timestamptz,
  cert_in_reportable   boolean not null default false,
  cert_in_reported_at  timestamptz,
  postmortem_url       text,
  legal_hold           boolean not null default false,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  constraint incidents_case_has_tenant check (kind = 'platform' or tenant_id is not null),
  constraint incidents_certin_6h check (not cert_in_reportable or cert_in_reported_at is null or cert_in_reported_at >= detected_at)
);
create index incidents_tenant_idx on public.incidents (tenant_id, started_at desc);
create index incidents_open_idx on public.incidents (status) where status not in ('resolved','closed');
create index incidents_affected_gin on public.incidents using gin (affected_tenant_ids);

create table public.incident_timeline (
  id           bigint generated always as identity primary key,
  incident_id  uuid not null references public.incidents(id) on delete cascade,
  tenant_id    uuid references public.tenants(id) on delete cascade,
  at           timestamptz not null default now(),
  actor_id     uuid references public.profiles(id) on delete set null,
  kind         text not null check (kind in ('note','status_change','notification','action','evidence')),
  body         text not null,
  internal     boolean not null default false,
  data         jsonb not null default '{}'::jsonb
);
create index incident_timeline_incident_idx on public.incident_timeline (incident_id, at);

-- ---------------------------------------------------------------------------
-- Support tickets
-- ---------------------------------------------------------------------------
create table public.support_tickets (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  site_id          uuid,
  number           bigint generated always as identity unique,
  opened_by        uuid references public.profiles(id) on delete set null,
  assignee_id      uuid references public.profiles(id) on delete set null,
  subject          text not null check (length(btrim(subject)) between 3 and 300),
  description      text,
  category         text not null default 'general' check (category in ('general','camera','alerts','billing','account','privacy','integration','bug','feature')),
  status           public.ticket_status not null default 'open',
  priority         public.priority not null default 'p3',
  channel          text not null default 'web' check (channel in ('web','mobile','whatsapp','email','phone')),
  related_alert_id uuid references public.alerts(id) on delete set null,
  sla_due_at       timestamptz,
  resolved_at      timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade
);
create index support_tickets_tenant_idx on public.support_tickets (tenant_id, created_at desc);
create index support_tickets_open_idx on public.support_tickets (status, priority) where status in ('open','pending_internal');

create table public.support_ticket_comments (
  id          uuid primary key default gen_random_uuid(),
  ticket_id   uuid not null,
  tenant_id   uuid not null references public.tenants(id) on delete cascade,
  author_id   uuid references public.profiles(id) on delete set null,
  body        text not null check (length(body) between 1 and 20000),
  internal    boolean not null default false,        -- WatchMAN-only notes, hidden from customers
  attachment_keys text[] not null default '{}',
  created_at  timestamptz not null default now(),
  foreign key (tenant_id, ticket_id) references public.support_tickets (tenant_id, id) on delete cascade
);
create index support_ticket_comments_ticket_idx on public.support_ticket_comments (ticket_id, created_at);

-- ---------------------------------------------------------------------------
-- Reports (daily WhatsApp summary, weekly/monthly PDFs)
-- ---------------------------------------------------------------------------
create table public.reports (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  site_id       uuid,
  kind          text not null check (kind in ('daily_summary','weekly','monthly','sla','custom')),
  period_start  timestamptz not null,
  period_end    timestamptz not null,
  locale        public.locale not null default 'ta',
  status        text not null default 'pending' check (status in ('pending','ready','failed','sent')),
  storage_key   text check (storage_key is null or starts_with(storage_key, tenant_id::text || '/')),
  summary       jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (tenant_id, site_id) references public.sites (tenant_id, id) on delete cascade,
  constraint reports_period check (period_end > period_start)
);
create unique index reports_uniq on public.reports (tenant_id, coalesce(site_id, '00000000-0000-0000-0000-000000000000'::uuid), kind, period_start, locale);

select wm.add_updated_at_trigger(t) from unnest(array[
  'public.api_keys','public.feature_flags','public.emergency_states','public.maintenance_windows','public.ai_provider_configs',
  'public.conversations','public.incidents','public.support_tickets','public.reports'
]::regclass[]) t;

-- Consent withdrawal trigger (function defined in 0007)
create trigger trg_staff_consents_withdrawn after update of status on public.staff_consents
  for each row execute function wm.on_consent_withdrawn();
