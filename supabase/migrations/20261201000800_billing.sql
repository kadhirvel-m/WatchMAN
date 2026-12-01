-- =============================================================================
-- WatchMAN 0008 — billing: plans, subscriptions, GST invoices, payments,
-- dealer commissions. All money is integer paise. GST 18% (CGST 9 + SGST 9
-- intra-state, IGST 18 inter-state).
-- =============================================================================

create table public.plans (
  id                    uuid primary key default gen_random_uuid(),
  code                  text not null unique check (code ~ '^[a-z0-9_]{2,64}$'),
  vertical              text not null check (vertical in ('jewellery','logistics','any')),
  kind                  text not null check (kind in ('base','addon','setup','usage','deposit')),
  name                  jsonb not null check (name ? 'en'),
  description           text,
  price_paise           bigint not null check (price_paise >= 0),
  billing_period        text not null check (billing_period in ('month','one_time','usage')),
  unit                  text not null default 'site' check (unit in ('site','store','hq','camera','lane','export','unit')),
  annual_price_paise    bigint generated always as (case when billing_period = 'month' then price_paise * 10 end) stored,  -- annual prepay: 2 months free
  is_custom             boolean not null default false,
  max_cameras           integer check (max_cameras > 0),
  max_gate_lanes        integer check (max_gate_lanes >= 0),
  max_docks             integer check (max_docks >= 0),
  min_quantity          integer not null default 1 check (min_quantity >= 1),
  included_packs        text[] not null default '{}',
  retention_days        integer check (retention_days in (30, 90, 365)),
  usage_included        integer check (usage_included >= 0),     -- e.g. 200 evidence exports/mo
  min_term_months       integer not null default 0 check (min_term_months between 0 and 60),
  features              jsonb not null default '{}'::jsonb,
  sac_code              text not null default '998314',
  gst_rate_bps          integer not null default 1800 check (gst_rate_bps between 0 and 2800),
  active                boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
comment on table public.plans is 'Price list from docs/04 (ex-GST, paise). Public catalogue: readable by any authenticated user.';

create table public.subscriptions (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  plan_id               uuid not null references public.plans(id),
  status                public.subscription_status not null default 'trialing',
  quantity              integer not null default 1 check (quantity >= 1),
  billing_interval      text not null default 'month' check (billing_interval in ('month','year')),
  retention_days        integer not null default 30 check (retention_days in (30, 90, 365)),
  current_period_start  timestamptz not null default now(),
  current_period_end    timestamptz not null,
  trial_end             timestamptz,
  min_term_end          timestamptz,
  cancel_at             timestamptz,
  cancelled_at          timestamptz,
  grace_until           timestamptz,           -- P11: 7 days
  dealer_id             uuid references public.dealers(id) on delete set null,
  mandate_provider      text check (mandate_provider in ('razorpay','cashfree','phonepe','manual')),
  mandate_ref           text,
  mandate_type          text check (mandate_type in ('upi_autopay','enach','card','none')),
  mandate_status        text check (mandate_status in ('pending','active','paused','revoked','failed')),
  mandate_max_paise     bigint check (mandate_max_paise between 0 and 1500000),  -- UPI AutoPay: keep under ₹15k (no re-auth)
  metadata              jsonb not null default '{}'::jsonb,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint subscriptions_period check (current_period_end > current_period_start)
);
create unique index subscriptions_one_live on public.subscriptions (tenant_id, plan_id) where status in ('trialing','active','past_due','grace','read_only');
create index subscriptions_tenant_idx on public.subscriptions (tenant_id);
create index subscriptions_renewal_idx on public.subscriptions (current_period_end) where status in ('active','past_due','grace');

create table public.subscription_items (
  id               uuid primary key default gen_random_uuid(),
  subscription_id  uuid not null references public.subscriptions(id) on delete cascade,
  tenant_id        uuid not null references public.tenants(id) on delete cascade,
  plan_id          uuid not null references public.plans(id),
  quantity         integer not null default 1 check (quantity >= 1),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (subscription_id, plan_id)
);

-- Supplier (WatchMAN) GST registration lives in a singleton settings table.
create table public.billing_settings (
  id               boolean primary key default true check (id),
  supplier_legal_name text not null default 'WatchMAN',
  supplier_gstin   text check (wm.is_gstin(supplier_gstin)),
  supplier_state_code text not null default '33' check (supplier_state_code ~ '^[0-9]{2}$'),   -- 33 = Tamil Nadu
  supplier_address jsonb not null default '{}'::jsonb,
  invoice_prefix   text not null default 'WM' check (invoice_prefix ~ '^[A-Z0-9]{1,6}$'),
  updated_at       timestamptz not null default now()
);
insert into public.billing_settings (id) values (true);

create table wm.invoice_counters (
  financial_year text primary key check (financial_year ~ '^[0-9]{4}-[0-9]{2}$'),
  last_number    integer not null default 0
);

create table public.invoices (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete restrict,
  subscription_id       uuid references public.subscriptions(id) on delete set null,
  number                text unique,                        -- assigned on issue: WM/2026-27/000001
  status                public.invoice_status not null default 'draft',
  issue_date            date,
  due_date              date,
  period_start          date,
  period_end            date,
  currency              text not null default 'INR' check (currency = 'INR'),
  supplier_gstin        text check (wm.is_gstin(supplier_gstin)),
  supplier_state_code   text check (supplier_state_code ~ '^[0-9]{2}$'),
  customer_legal_name   text,
  customer_gstin        text check (wm.is_gstin(customer_gstin)),
  place_of_supply       text check (place_of_supply ~ '^[0-9]{2}$'),
  billing_address       jsonb not null default '{}'::jsonb,
  reverse_charge        boolean not null default false,
  gst_rate_bps          integer not null default 1800 check (gst_rate_bps between 0 and 2800),
  subtotal_paise        bigint not null default 0 check (subtotal_paise >= 0),
  discount_paise        bigint not null default 0 check (discount_paise >= 0),
  taxable_paise         bigint not null default 0 check (taxable_paise >= 0),
  cgst_paise            bigint not null default 0 check (cgst_paise >= 0),
  sgst_paise            bigint not null default 0 check (sgst_paise >= 0),
  igst_paise            bigint not null default 0 check (igst_paise >= 0),
  total_paise           bigint not null default 0 check (total_paise >= 0),
  amount_paid_paise     bigint not null default 0 check (amount_paid_paise >= 0),
  irn                   text,                               -- e-invoice reference (if turnover requires)
  pdf_storage_key       text,
  notes                 text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint invoices_tax_split check (igst_paise = 0 or (cgst_paise = 0 and sgst_paise = 0)),
  constraint invoices_cgst_eq_sgst check (cgst_paise = sgst_paise),
  constraint invoices_taxable check (taxable_paise = subtotal_paise - discount_paise),
  constraint invoices_total check (total_paise = taxable_paise + cgst_paise + sgst_paise + igst_paise),
  constraint invoices_issued_complete check (status = 'draft' or (number is not null and issue_date is not null and place_of_supply is not null))
);
create index invoices_tenant_idx on public.invoices (tenant_id, issue_date desc);
create index invoices_open_idx on public.invoices (due_date) where status in ('issued','partially_paid','overdue');

create table public.invoice_lines (
  id                uuid primary key default gen_random_uuid(),
  invoice_id        uuid not null references public.invoices(id) on delete cascade,
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  plan_id           uuid references public.plans(id),
  description       text not null,
  sac_code          text not null default '998314',
  quantity          numeric(12,3) not null default 1 check (quantity > 0),
  unit_price_paise  bigint not null check (unit_price_paise >= 0),
  discount_paise    bigint not null default 0 check (discount_paise >= 0),
  amount_paise      bigint generated always as (round(quantity * unit_price_paise)::bigint) stored,
  created_at        timestamptz not null default now()
);
create index invoice_lines_invoice_idx on public.invoice_lines (invoice_id);

-- Recompute invoice totals from lines; GST split by place of supply.
create or replace function wm.recompute_invoice(p_invoice_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare inv public.invoices; v_sub bigint; v_disc bigint; v_taxable bigint; v_tax bigint; v_half bigint; v_state text;
begin
  select * into inv from public.invoices where id = p_invoice_id for update;
  if not found then return; end if;
  if inv.status <> 'draft' then
    raise exception 'invoice % is %, totals are frozen', inv.number, inv.status using errcode = 'check_violation';
  end if;
  select coalesce(sum(amount_paise), 0), coalesce(sum(discount_paise), 0) into v_sub, v_disc
    from public.invoice_lines where invoice_id = p_invoice_id;
  v_disc := least(v_disc, v_sub);
  v_taxable := v_sub - v_disc;
  v_state := coalesce(inv.supplier_state_code, (select supplier_state_code from public.billing_settings));
  if inv.reverse_charge then
    v_tax := 0;
  else
    v_tax := round(v_taxable * inv.gst_rate_bps / 10000.0)::bigint;
  end if;
  if inv.place_of_supply is null or inv.place_of_supply = v_state then
    v_half := round(v_tax / 2.0)::bigint;   -- CGST = SGST = half (rounded) of 18%
    update public.invoices set subtotal_paise = v_sub, discount_paise = v_disc, taxable_paise = v_taxable,
           cgst_paise = v_half, sgst_paise = v_half, igst_paise = 0, total_paise = v_taxable + 2 * v_half
     where id = p_invoice_id;
  else
    update public.invoices set subtotal_paise = v_sub, discount_paise = v_disc, taxable_paise = v_taxable,
           cgst_paise = 0, sgst_paise = 0, igst_paise = v_tax, total_paise = v_taxable + v_tax
     where id = p_invoice_id;
  end if;
end $$;

create or replace function wm.invoice_lines_changed() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform wm.recompute_invoice(coalesce(new.invoice_id, old.invoice_id));
  return null;
end $$;
create trigger trg_invoice_lines_recompute after insert or update or delete on public.invoice_lines
  for each row execute function wm.invoice_lines_changed();

-- Consecutive GST invoice number per Indian financial year (Apr-Mar), assigned on issue.
create or replace function wm.assign_invoice_number() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_fy text; v_n int; v_d date; v_prefix text;
begin
  if new.status <> 'draft' and old.status = 'draft' then
    v_d := coalesce(new.issue_date, (now() at time zone 'Asia/Kolkata')::date);
    new.issue_date := v_d;
    new.supplier_gstin := coalesce(new.supplier_gstin, (select supplier_gstin from public.billing_settings));
    new.supplier_state_code := coalesce(new.supplier_state_code, (select supplier_state_code from public.billing_settings));
    if new.number is null then
      v_fy := case when extract(month from v_d) >= 4
                   then to_char(v_d, 'YYYY') || '-' || to_char((v_d + interval '1 year'), 'YY')
                   else to_char((v_d - interval '1 year'), 'YYYY') || '-' || to_char(v_d, 'YY') end;
      insert into wm.invoice_counters as c (financial_year, last_number) values (v_fy, 1)
        on conflict (financial_year) do update set last_number = c.last_number + 1
        returning last_number into v_n;
      select invoice_prefix into v_prefix from public.billing_settings;
      new.number := v_prefix || '/' || v_fy || '/' || lpad(v_n::text, 6, '0');
    end if;
  elsif old.status <> 'draft' and (new.subtotal_paise, new.taxable_paise, new.cgst_paise, new.sgst_paise, new.igst_paise, new.total_paise, new.number, new.customer_gstin)
          is distinct from (old.subtotal_paise, old.taxable_paise, old.cgst_paise, old.sgst_paise, old.igst_paise, old.total_paise, old.number, old.customer_gstin) then
    raise exception 'issued invoices are immutable; raise a credit note instead' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger trg_invoices_issue before update on public.invoices for each row execute function wm.assign_invoice_number();

create table public.payments (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete restrict,
  invoice_id            uuid references public.invoices(id) on delete set null,
  subscription_id       uuid references public.subscriptions(id) on delete set null,
  provider              text not null check (provider in ('razorpay','cashfree','phonepe','manual','bank_transfer')),
  provider_payment_id   text,
  method                text check (method in ('upi','upi_autopay','enach','card','netbanking','neft','rtgs','cash','cheque')),
  amount_paise          bigint not null check (amount_paise > 0),
  refunded_paise        bigint not null default 0 check (refunded_paise >= 0),
  status                public.payment_status not null default 'created',
  failure_reason        text,
  captured_at           timestamptz,
  raw                   jsonb not null default '{}'::jsonb,   -- provider payload with PII stripped
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint payments_refund_le_amount check (refunded_paise <= amount_paise)
);
create unique index payments_provider_uniq on public.payments (provider, provider_payment_id) where provider_payment_id is not null;
create index payments_invoice_idx on public.payments (invoice_id);
create index payments_tenant_idx on public.payments (tenant_id, created_at desc);

create table public.commissions (
  id               uuid primary key default gen_random_uuid(),
  dealer_id        uuid not null references public.dealers(id) on delete restrict,
  tenant_id        uuid not null references public.tenants(id) on delete restrict,
  invoice_id       uuid references public.invoices(id) on delete set null,
  payment_id       uuid references public.payments(id) on delete set null,
  rate_bps         integer not null check (rate_bps between 0 and 10000),
  base_paise       bigint not null check (base_paise >= 0),          -- ex-GST collected amount
  amount_paise     bigint not null check (amount_paise >= 0),
  status           text not null default 'accrued' check (status in ('accrued','approved','paid','reversed')),
  period_month     date not null check (extract(day from period_month) = 1),
  paid_at          timestamptz,
  payout_ref       text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (payment_id)
);
create index commissions_dealer_idx on public.commissions (dealer_id, period_month desc);

-- Payment captured -> invoice paid state + dealer commission accrual (ex-GST base)
create or replace function wm.on_payment_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare inv public.invoices; v_paid bigint; v_dt record; v_base bigint;
begin
  if new.invoice_id is null then return new; end if;
  select coalesce(sum(amount_paise - refunded_paise), 0) into v_paid
    from public.payments where invoice_id = new.invoice_id and status in ('captured','partially_refunded','refunded');
  select * into inv from public.invoices where id = new.invoice_id;
  if inv.status <> 'draft' and inv.status <> 'void' then
    update public.invoices set amount_paid_paise = v_paid,
           status = case when v_paid >= inv.total_paise then 'paid'::public.invoice_status
                         when v_paid > 0 then 'partially_paid'::public.invoice_status
                         else status end
     where id = new.invoice_id;
  end if;
  if new.status = 'captured' and (tg_op = 'INSERT' or old.status is distinct from 'captured') then
    select dt.dealer_id, coalesce(dt.commission_bps, d.default_commission_bps) as bps into v_dt
      from public.dealer_tenants dt join public.dealers d on d.id = dt.dealer_id
     where dt.tenant_id = new.tenant_id and dt.ended_at is null;
    if v_dt.dealer_id is not null and inv.total_paise > 0 then
      v_base := (new.amount_paise::numeric * inv.taxable_paise / inv.total_paise)::bigint;
      insert into public.commissions (dealer_id, tenant_id, invoice_id, payment_id, rate_bps, base_paise, amount_paise, period_month)
      values (v_dt.dealer_id, new.tenant_id, new.invoice_id, new.id, v_dt.bps, v_base, (v_base * v_dt.bps / 10000), date_trunc('month', coalesce(new.captured_at, now()))::date)
      on conflict (payment_id) do nothing;
    end if;
  end if;
  return new;
end $$;
create trigger trg_payments_apply after insert or update of status, amount_paise, refunded_paise on public.payments
  for each row execute function wm.on_payment_change();

select wm.add_updated_at_trigger(t) from unnest(array[
  'public.plans','public.subscriptions','public.subscription_items','public.invoices','public.payments','public.commissions','public.billing_settings'
]::regclass[]) t;
