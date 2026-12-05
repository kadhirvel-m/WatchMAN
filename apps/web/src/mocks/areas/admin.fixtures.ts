/**
 * Mock fixtures owned by the `admin` area (super-admin console). Runs once at the end of createMockDb() and on every
 * test DB reset. Deterministic: timestamps derive from ctx.now and ids from ctx.id(5xx, n) — groups 500–599 render as
 * the `85xx` UUID segment reserved for this area (docs/ui-rebuild/SCREENS.md §3).
 *
 * Only *platform-level* data is added (more customers, dealers, invoices of those customers, platform audit, AI usage
 * history, support tickets, incidents, flags). Rows of the two demo tenants that tenant-facing screens and tests count
 * (Lakshmi alerts, invoices, tickets, audit) are left untouched.
 */
import type * as T from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import type { MockDb, MockMembership, MockUser } from '../fixtures';
import { areaStore, type AreaSeed, type SeedCtx } from './store';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface DunningNotice {
  id: string;
  tenant_id: string;
  invoice_id: string | null;
  kind: 'reminder' | 'grace_started' | 'read_only' | 'paused' | 'restored';
  channel: 'whatsapp' | 'email' | 'sms';
  sent_at: string;
  status: 'delivered' | 'read' | 'failed';
}

export interface AdminStore {
  ticketComments: T.Schemas['SupportTicketComments'][];
  invoiceLines: T.Schemas['InvoiceLines'][];
  notices: DunningNotice[];
  /** Feature-flag / plan / rule-definition row versions for If-Match (412) checks. */
  versions: Record<string, number>;
}

export const adminStore = (db: MockDb) =>
  areaStore<AdminStore>(db, 'admin', () => ({ ticketComments: [], invoiceLines: [], notices: [], versions: {} }));

interface NewTenant {
  key: string;
  name: string;
  legal: string;
  vertical: 'jewellery' | 'logistics';
  status: string;
  city: string;
  ageDays: number;
  plan: 0 | 1 | 2;
  cameras: number;
  dealer: 'kongu' | 'madurai' | null;
  owner: [string, string];
  extra?: Partial<T.Tenant>;
}

/** Ten more customers so the platform screens have realistic spread (statuses, verticals, dealers, dunning). */
const NEW_TENANTS: NewTenant[] = [
  { key: 'ganesh', name: 'Ganesh Gold Palace', legal: 'Ganesh Gold Palace Pvt Ltd', vertical: 'jewellery', status: 'active', city: 'Coimbatore', ageDays: 210, plan: 1, cameras: 14, dealer: 'kongu', owner: ['Ganesh Subramanian', 'owner@ganeshgold.in'] },
  { key: 'saravana', name: 'Saravana Bullion & Jewels', legal: 'Saravana Bullion LLP', vertical: 'jewellery', status: 'active', city: 'Tiruchirappalli', ageDays: 160, plan: 1, cameras: 9, dealer: 'madurai', owner: ['Saravanan K', 'owner@saravanabullion.in'] },
  { key: 'kovai', name: 'Kovai Express Cargo', legal: 'Kovai Express Cargo Pvt Ltd', vertical: 'logistics', status: 'active', city: 'Coimbatore', ageDays: 300, plan: 2, cameras: 22, dealer: 'kongu', owner: ['Meenakshi Sundaram', 'owner@kovaiexpress.in'] },
  { key: 'thanjai', name: 'Thanjai Thangam Jewellers', legal: 'Thanjai Thangam Jewellers', vertical: 'jewellery', status: 'grace', city: 'Thanjavur', ageDays: 95, plan: 0, cameras: 6, dealer: 'madurai', owner: ['Rajendran P', 'owner@thanjaithangam.in'], extra: { grace_until: 'grace:2' } },
  { key: 'velan', name: 'Velan Transport Co.', legal: 'Velan Transport Company', vertical: 'logistics', status: 'read_only', city: 'Salem', ageDays: 140, plan: 2, cameras: 12, dealer: null, owner: ['Velmurugan A', 'owner@velantransport.in'], extra: { read_only_since: 'ago:3', grace_until: 'ago:3' } },
  { key: 'annai', name: 'Annai Jewellery Mart', legal: 'Annai Jewellery Mart', vertical: 'jewellery', status: 'paused', city: 'Tirunelveli', ageDays: 250, plan: 0, cameras: 4, dealer: 'madurai', owner: ['Selvi Annamalai', 'owner@annaijewellery.in'], extra: { paused_since: 'ago:9', read_only_since: 'ago:16', grace_until: 'ago:16' } },
  { key: 'marina', name: 'Marina Port Logistics', legal: 'Marina Port Logistics Pvt Ltd', vertical: 'logistics', status: 'shadow', city: 'Chennai', ageDays: 3, plan: 2, cameras: 18, dealer: 'kongu', owner: ['Farhan Ahmed', 'owner@marinaport.in'], extra: { shadow_mode_until: 'ahead:11' } },
  { key: 'pondy', name: 'Pondy Pearl Jewellers', legal: 'Pondy Pearl Jewellers', vertical: 'jewellery', status: 'shadow', city: 'Puducherry', ageDays: 12, plan: 1, cameras: 5, dealer: 'madurai', owner: ['Anitha Joseph', 'owner@pondypearl.in'], extra: { shadow_mode_until: 'ahead:2', state_code: '34' } },
  { key: 'erode', name: 'Erode Textile Warehousing', legal: 'Erode Textile Warehousing LLP', vertical: 'logistics', status: 'shadow', city: 'Erode', ageDays: 1, plan: 2, cameras: 0, dealer: 'kongu', owner: ['Prakash Gounder', 'owner@erodetextile.in'], extra: { shadow_mode_until: 'ahead:14' } },
  { key: 'royal', name: 'Royal Diamonds Madurai', legal: 'Royal Diamonds', vertical: 'jewellery', status: 'cancelled', city: 'Madurai', ageDays: 400, plan: 0, cameras: 0, dealer: null, owner: ['Karim Basha', 'owner@royaldiamonds.in'], extra: { status_reason: 'Closed the branch; data kept until retention ends', status_override: true } },
];

const PLAN_IDS = (db: MockDb) => db.plans.map((p) => p.id ?? '');

function stamp(spec: string | null | undefined, now: number): string | null {
  if (!spec) return null;
  const [kind, n] = spec.split(':');
  const days = Number(n);
  if (kind === 'ago') return new Date(now - days * DAY).toISOString();
  if (kind === 'ahead' || kind === 'grace') return new Date(now + days * DAY).toISOString();
  return spec;
}

export const seed: AreaSeed = (db, ctx) => {
  const { now, id } = ctx;
  const iso = (ms: number) => new Date(ms).toISOString();
  const created = iso(now - 120 * DAY);
  const store = adminStore(db);

  // ---- dealers -------------------------------------------------------------------------------------------------
  const KONGU = db.dealers[1]?.id ?? id(2, 2);
  const MADURAI = id(501, 1);
  db.dealers.push(
    { id: MADURAI, name: 'Madurai Vision Security', legal_name: 'Madurai Vision Security Pvt Ltd', contact_email: 'sales@maduraivision.in', contact_phone_e164: '+919843012345', default_commission_bps: 1800, status: 'active', state_code: '33', gstin: '33AAHCM4521K1ZQ', metadata: toJson({ city: 'Madurai' }), created_at: iso(now - 300 * DAY), updated_at: iso(now - 10 * DAY) },
    { id: id(501, 2), name: 'Chola CCTV Traders', contact_email: 'chola.cctv@gmail.com', contact_phone_e164: '+919790011223', default_commission_bps: 1000, status: 'suspended', state_code: '33', metadata: toJson({ city: 'Kumbakonam', note: 'KYC pending' }), created_at: iso(now - 200 * DAY), updated_at: iso(now - 40 * DAY) },
  );
  const dealerOf = { kongu: KONGU, madurai: MADURAI } as const;

  // ---- tenants + owners + subscriptions + sites + cameras ----------------------------------------------------------
  const plans = PLAN_IDS(db);
  NEW_TENANTS.forEach((n, i) => {
    const tid = id(500, i + 1);
    const ex = n.extra ?? {};
    const tenant: T.Tenant = {
      id: tid, name: n.name, slug: n.key, legal_name: n.legal, vertical: n.vertical, status: n.status, timezone: 'Asia/Kolkata', default_locale: n.vertical === 'jewellery' ? 'ta' : 'en',
      state_code: (ex.state_code as string | undefined) ?? '33', data_region: 'in', gstin: i % 3 === 0 ? `33AAB${String.fromCharCode(67 + i)}T${1200 + i}F1Z${i}` : null,
      billing_email: n.owner[1], settings: toJson({ city: n.city }), created_at: iso(now - n.ageDays * DAY), updated_at: iso(now - Math.min(n.ageDays, 5) * DAY),
      grace_until: stamp(ex.grace_until as string | undefined, now), read_only_since: stamp(ex.read_only_since as string | undefined, now), paused_since: stamp(ex.paused_since as string | undefined, now),
      shadow_mode_until: stamp(ex.shadow_mode_until as string | undefined, now), status_reason: (ex.status_reason as string | undefined) ?? null, status_override: (ex.status_override as boolean | undefined) ?? false,
      status_changed_at: n.status === 'active' ? null : iso(now - 3 * DAY),
    };
    db.tenants.push(tenant);
    const owner: MockUser = { id: id(515, i + 1), email: n.owner[1], phone: `+9198400${String(10_000 + i * 37).slice(-5)}`, full_name: n.owner[0], role: 'tenant_owner', tenant_id: tid, dealer_id: null, locale: n.vertical === 'jewellery' ? 'ta' : 'en' };
    db.users.push(owner);
    const mem: MockMembership = { id: id(516, i + 1), user_id: owner.id, role_key: 'tenant_owner', scope_type: 'tenant', tenant_id: tid, site_id: null, dealer_id: null, expires_at: null };
    db.memberships.push(mem);
    if (n.dealer) db.dealerTenants.push({ dealer_id: dealerOf[n.dealer], tenant_id: tid, commission_bps: n.dealer === 'madurai' ? 1800 : 1200 });

    if (n.status !== 'cancelled' && n.cameras > 0) {
      const subStatus = n.status === 'grace' || n.status === 'read_only' || n.status === 'paused' ? 'past_due' : n.status === 'shadow' ? 'trialing' : 'active';
      db.subscriptions.push({
        id: id(502, i + 1), tenant_id: tid, plan_id: plans[n.plan] ?? null, quantity: n.cameras, retention_days: n.plan === 2 ? 90 : 30, status: subStatus, billing_interval: 'month',
        dealer_id: n.dealer ? dealerOf[n.dealer] : null, current_period_start: iso(now - 18 * DAY), current_period_end: iso(now + 12 * DAY), trial_end: n.status === 'shadow' ? stamp(ex.shadow_mode_until as string, now) : null,
        mandate_provider: 'razorpay', mandate_type: i % 2 ? 'upi_autopay' : 'emandate', mandate_status: subStatus === 'past_due' ? 'failed' : 'active', grace_until: tenant.grace_until ?? null, created_at: tenant.created_at, updated_at: iso(now - DAY),
      });
    }

    // Sites + cameras for live customers (fleet, 360 health tab).
    if (n.cameras > 0 && n.status !== 'cancelled') {
      const siteCount = n.cameras > 12 ? 2 : 1;
      for (let s = 0; s < siteCount; s++) {
        const sid = id(504, i * 10 + s + 1);
        db.sites.push({
          id: sid, tenant_id: tid, name: s === 0 ? (n.vertical === 'jewellery' ? `${n.city} Main Showroom` : `${n.city} Hub`) : (n.vertical === 'jewellery' ? `${n.city} Bazaar Branch` : `${n.city} Cross-dock`),
          code: `${n.key.slice(0, 3).toUpperCase()}${s + 1}`, kind: n.vertical === 'jewellery' ? 'showroom' : 'warehouse', status: n.status === 'shadow' ? 'commissioning' : 'active', connection_mode: 'connector', timezone: 'Asia/Kolkata',
          address: toJson({ line1: `${12 + i * 7} Main Road`, city: n.city, state: 'Tamil Nadu' }), business_hours: toJson({ open: '10:00', close: '21:00', days: [1, 2, 3, 4, 5, 6] }),
          shadow_mode_until: tenant.shadow_mode_until ?? null, upload_mbps_tested: 6 + (i % 5) * 3, config_version: 1, created_at: tenant.created_at, updated_at: tenant.updated_at,
        });
        const per = Math.ceil(n.cameras / siteCount);
        for (let c = 0; c < per; c++) {
          const k = i * 100 + s * 40 + c + 1;
          const cid = id(505, k);
          // Spread of V01–V12 situations: mostly online; a few degraded / offline / auth failed / tampered.
          const roll = (k * 7) % 23;
          const status = n.status === 'paused' ? 'offline' : roll === 0 ? 'offline' : roll === 5 ? 'auth_failed' : roll === 9 ? 'tampered' : roll === 13 || roll === 17 ? 'degraded' : roll === 21 ? 'unreachable' : 'online';
          const reason = status === 'offline' ? (n.status === 'paused' ? 'analysis paused (non-payment)' : 'no frames for 14 min (power cut likely)') : status === 'auth_failed' ? 'DVR rejected credentials (3 attempts, retry stopped)' : status === 'tampered' ? 'view blocked (brightness drop 88%)' : status === 'degraded' ? (roll === 13 ? 'bandwidth low: keyframe-only mode' : 'frozen frames detected, reconnecting') : status === 'unreachable' ? 'DVR unreachable (backoff 60 s)' : null;
          const lastFrame = status === 'online' || status === 'degraded' ? iso(now - 20_000) : iso(now - (15 + c) * MIN);
          const name = n.vertical === 'jewellery' ? ['Main entrance', 'Counter 1 overhead', 'Counter 2 overhead', 'Locker room', 'Billing desk', 'Back office', 'Staircase', 'Street view'][c % 8]! : ['Gate lane 1 ANPR', 'Gate lane 2', 'Dock 1', 'Dock 2', 'Yard east', 'Weighbridge', 'Packing line', 'Perimeter north'][c % 8]!;
          db.cameras.push({
            id: cid, tenant_id: tid, site_id: sid, recorder_id: null, name: c >= 8 ? `${name} ${Math.floor(c / 8) + 1}` : name, channel: c + 1, kind: n.vertical === 'jewellery' ? (c % 3 === 1 ? 'counter_overhead' : 'general') : (c === 0 ? 'anpr' : 'general'),
            status, status_reason: reason, last_frame_at: lastFrame, analysis_enabled: n.status !== 'paused', analysis_fps: 5, codec: c % 2 ? 'h265' : 'h264', resolution: '1920x1080', use_main_stream: false, has_credentials: true, config_version: 1, created_at: tenant.created_at, updated_at: tenant.updated_at,
          });
          db.cameraHealth.push({
            camera_id: cid, tenant_id: tid, site_id: sid, status, reason, last_frame_at: lastFrame, consecutive_failures: status === 'online' ? 0 : status === 'degraded' ? 2 : 3 + (c % 9),
            fps_in: status === 'online' ? 5 : status === 'degraded' ? 1 : 0, bitrate_kbps: status === 'online' ? 480 + (c % 5) * 40 : status === 'degraded' ? 96 : 0, reported_at: iso(now - 15_000), updated_at: iso(now - 15_000),
          });
        }
      }
    }
  });

  const T_ = (key: string) => id(500, NEW_TENANTS.findIndex((n) => n.key === key) + 1);

  // ---- invoices + lines for the new customers ------------------------------------------------------------------
  const inv = (n: number, tenantKey: string, status: string, month: string, base: number, paid: number, extra: Partial<T.Invoice> = {}): T.Invoice => {
    const tid = T_(tenantKey);
    const t = db.tenants.find((x) => x.id === tid);
    const issue = `${month}-01`;
    const due = `${month}-08`;
    const igst = t?.state_code && t.state_code !== '33';
    return {
      id: id(503, n), tenant_id: tid, subscription_id: id(502, NEW_TENANTS.findIndex((x) => x.key === tenantKey) + 1), number: status === 'draft' ? null : `WM/2026-27/${String(200 + n).padStart(5, '0')}`,
      period_start: issue, period_end: `${month}-28`, issue_date: status === 'draft' ? null : issue, due_date: status === 'draft' ? null : due,
      subtotal_paise: base, taxable_paise: base, cgst_paise: igst ? 0 : Math.round(base * 0.09), sgst_paise: igst ? 0 : Math.round(base * 0.09), igst_paise: igst ? Math.round(base * 0.18) : 0,
      total_paise: Math.round(base * 1.18), amount_paid_paise: paid, status, currency: 'INR', gst_rate_bps: 1800, customer_legal_name: t?.legal_name ?? t?.name ?? '', customer_gstin: t?.gstin ?? null,
      place_of_supply: t?.state_code ?? '33', supplier_gstin: '33AACCW7788M1Z2', supplier_state_code: '33', irn: status === 'draft' ? null : `IRN${String(9_000_000 + n * 7919).padStart(12, '0')}`, pdf_storage_key: null, created_at: iso(now - 2 * DAY), updated_at: iso(now - DAY), ...extra,
    };
  };
  const newInvoices = [
    inv(1, 'ganesh', 'issued', '2026-12', 14 * 149_900, 0),
    inv(2, 'ganesh', 'paid', '2026-11', 14 * 149_900, Math.round(14 * 149_900 * 1.18)),
    inv(3, 'kovai', 'partially_paid', '2026-12', 22 * 199_900, 2_000_000),
    inv(4, 'thanjai', 'overdue', '2026-11', 6 * 99_900, 0),
    inv(5, 'velan', 'overdue', '2026-10', 12 * 199_900, 0),
    inv(6, 'velan', 'overdue', '2026-11', 12 * 199_900, 0),
    inv(7, 'annai', 'overdue', '2026-09', 4 * 99_900, 0),
    inv(8, 'saravana', 'draft', '2026-12', 9 * 149_900, 0),
    inv(9, 'pondy', 'draft', '2026-12', 5 * 149_900 + 1_500_000, 0, { notes: 'Includes one-time installation charge' }),
    inv(10, 'saravana', 'paid', '2026-11', 9 * 149_900, Math.round(9 * 149_900 * 1.18)),
  ];
  db.invoices.push(...newInvoices);
  newInvoices.forEach((x, k) => {
    const sub = db.subscriptions.find((s) => s.id === x.subscription_id);
    const qty = sub?.quantity ?? 1;
    const unit = db.plans.find((p) => p.id === sub?.plan_id)?.price_paise ?? 99_900;
    store.invoiceLines.push({ id: id(512, k * 3 + 1), invoice_id: x.id, tenant_id: x.tenant_id, description: `${db.plans.find((p) => p.id === sub?.plan_id)?.code ?? 'plan'} · camera-month`, quantity: qty, unit_price_paise: unit, amount_paise: qty * unit, discount_paise: 0, sac_code: '998319', plan_id: sub?.plan_id ?? null, created_at: x.created_at });
    if ((x.subtotal_paise ?? 0) > qty * unit) store.invoiceLines.push({ id: id(512, k * 3 + 2), invoice_id: x.id, tenant_id: x.tenant_id, description: 'Installation and commissioning (one-time)', quantity: 1, unit_price_paise: (x.subtotal_paise ?? 0) - qty * unit, amount_paise: (x.subtotal_paise ?? 0) - qty * unit, discount_paise: 0, sac_code: '998713', plan_id: null, created_at: x.created_at });
  });
  // Lines for the core invoices too, so the admin invoice page always has a breakdown.
  db.invoices.filter((x) => !x.id?.includes('-8503-')).forEach((x, k) => {
    const sub = db.subscriptions.find((s) => s.id === x.subscription_id);
    const plan = db.plans.find((p) => p.id === sub?.plan_id);
    const qty = sub?.quantity ?? 1;
    const unit = Math.round((x.subtotal_paise ?? 0) / qty);
    store.invoiceLines.push({ id: id(512, 500 + k), invoice_id: x.id, tenant_id: x.tenant_id, description: `${plan?.code ?? 'plan'} · camera-month`, quantity: qty, unit_price_paise: unit, amount_paise: unit * qty, discount_paise: 0, sac_code: '998319', plan_id: plan?.id ?? null, created_at: x.created_at });
  });
  // (No payment rows are seeded: tenant tests count db.payments.)

  // Dunning notice history (P11: reminder → grace → read-only → paused).
  const notice = (n: number, key: string, kind: DunningNotice['kind'], daysAgo: number, channel: DunningNotice['channel'] = 'whatsapp', status: DunningNotice['status'] = 'read', invoice: string | null = null) =>
    store.notices.push({ id: id(518, n), tenant_id: key.includes('-') ? key : T_(key), invoice_id: invoice, kind, channel, sent_at: iso(now - daysAgo * DAY - n * HOUR), status });
  notice(1, 'thanjai', 'reminder', 9, 'whatsapp', 'read', id(503, 4));
  notice(2, 'thanjai', 'grace_started', 5, 'whatsapp', 'delivered', id(503, 4));
  notice(3, 'thanjai', 'grace_started', 5, 'email', 'delivered', id(503, 4));
  notice(4, 'velan', 'reminder', 24, 'whatsapp', 'read', id(503, 5));
  notice(5, 'velan', 'grace_started', 10, 'whatsapp', 'read', id(503, 5));
  notice(6, 'velan', 'read_only', 3, 'whatsapp', 'read', id(503, 5));
  notice(7, 'velan', 'read_only', 3, 'sms', 'failed', id(503, 5));
  notice(8, 'annai', 'reminder', 30, 'whatsapp', 'read', id(503, 7));
  notice(9, 'annai', 'grace_started', 23, 'whatsapp', 'read', id(503, 7));
  notice(10, 'annai', 'read_only', 16, 'whatsapp', 'read', id(503, 7));
  notice(11, 'annai', 'paused', 9, 'whatsapp', 'delivered', id(503, 7));
  notice(12, ctx.tenants.murugan, 'reminder', 8, 'whatsapp', 'read', db.invoices.find((x) => x.tenant_id === ctx.tenants.murugan)?.id ?? null);
  notice(13, ctx.tenants.murugan, 'grace_started', 2, 'whatsapp', 'delivered', db.invoices.find((x) => x.tenant_id === ctx.tenants.murugan)?.id ?? null);

  // ---- commissions ---------------------------------------------------------------------------------------------
  const commission = (n: number, dealer: string, tenantKey: string, month: string, base: number, rate: number, status: string, paidDaysAgo?: number): T.Commission => ({
    id: id(513, n), dealer_id: dealer, tenant_id: T_(tenantKey), period_month: month, base_paise: base, rate_bps: rate, amount_paise: Math.round((base * rate) / 10_000), status,
    paid_at: paidDaysAgo ? iso(now - paidDaysAgo * DAY) : null, payout_ref: paidDaysAgo ? `NEFT-${77_000 + n}` : null, created_at: iso(now - 30 * DAY), updated_at: iso(now - 2 * DAY),
  });
  db.commissions.push(
    commission(1, KONGU, 'ganesh', '2026-11-01', 14 * 149_900, 1200, 'accrued'),
    commission(2, KONGU, 'kovai', '2026-11-01', 22 * 199_900, 1200, 'approved'),
    commission(3, KONGU, 'ganesh', '2026-10-01', 14 * 149_900, 1200, 'paid', 22),
    commission(4, KONGU, 'kovai', '2026-10-01', 22 * 199_900, 1200, 'paid', 22),
    commission(5, MADURAI, 'saravana', '2026-11-01', 9 * 149_900, 1800, 'accrued'),
    commission(6, MADURAI, 'thanjai', '2026-11-01', 6 * 99_900, 1800, 'on_hold'),
    commission(7, MADURAI, 'saravana', '2026-10-01', 9 * 149_900, 1800, 'paid', 21),
    commission(8, MADURAI, 'annai', '2026-08-01', 4 * 99_900, 1800, 'clawed_back'),
  );

  // ---- AI usage: 30 days of daily roll-ups per tenant × provider × task ----------------------------------------------
  const live = db.tenants.filter((t) => t.status !== 'cancelled' && t.status !== 'paused').map((t) => t.id ?? '');
  const mix: [T.AiProviderId, string, string, number, number][] = [
    // provider, model, task, cost paise per call, latency ms
    ['vertex_gemini', 'gemini-2.5-flash', 'verify', 22, 1750],
    ['anthropic', 'claude-haiku', 'verify', 18, 2300],
    ['vllm', 'qwen2.5-vl-7b', 'verify', 0, 900],
    ['vertex_gemini', 'gemini-2.5-pro', 'assistant', 90, 2600],
    ['sarvam', 'saarika-v2', 'transcribe', 6, 1300],
    ['vertex_gemini', 'gemini-2.5-flash', 'summary', 35, 2100],
  ];
  let seq = 850_000;
  for (let d = 1; d <= 30; d++) {
    live.forEach((tid, ti) => {
      mix.forEach(([provider, model, task, unit, latency], mi) => {
        const size = tid === ctx.tenants.lakshmi ? 1.6 : tid === ctx.tenants.kaveri ? 1.3 : 0.6 + (ti % 4) * 0.25;
        const wave = 1 + 0.25 * Math.sin((d + ti) / 3);
        const calls = Math.max(1, Math.round((task === 'verify' ? 40 : task === 'assistant' ? 9 : 4) * size * wave * (mi === 1 && d < 4 ? 2.2 : 1)));
        db.aiUsage.push({
          id: ++seq, tenant_id: tid, provider, model, task, at: iso(now - d * DAY - (mi * 37 + ti * 11) * MIN), status: 'ok', latency_ms: latency + ((d * 13 + ti) % 7) * 40,
          cost_paise: calls * unit, input_tokens: calls * 1200, output_tokens: calls * 90, images: task === 'verify' ? calls * 6 : 0, audio_seconds: task === 'transcribe' ? calls * 14 : 0, request_id: `rollup-${d}-${ti}-${mi}`, fallback_from: mi === 1 && d < 4 ? 'vertex_gemini' : null,
        });
      });
    });
  }
  // Recent minute-level rows keep the provider health picture: OpenAI erroring, others fine.
  db.aiUsage.push(
    { id: ++seq, tenant_id: ctx.tenants.kaveri, provider: 'openai', model: 'gpt-4.1-mini', task: 'assistant', at: iso(now - 9 * MIN), status: 'error', latency_ms: 8000, cost_paise: 0, input_tokens: 900, output_tokens: 0, images: 0, request_id: 'req-oa-timeout-1', fallback_from: null },
    { id: ++seq, tenant_id: T_('ganesh'), provider: 'anthropic', model: 'claude-haiku', task: 'verify', at: iso(now - 12 * MIN), status: 'ok', latency_ms: 2100, cost_paise: 19, input_tokens: 1200, output_tokens: 70, images: 6, request_id: 'req-an-1', fallback_from: 'vertex_gemini' },
  );

  // ---- support tickets + comments --------------------------------------------------------------------------------
  const ticket = (n: number, number: number, tenant: string, subject: string, category: string, priority: string, status: string, ageH: number, slaH: number | null, assignee: string | null, channel = 'whatsapp'): T.SupportTicket => ({
    id: id(506, n), number, tenant_id: tenant, subject, category, priority, status, assignee_id: assignee, channel, created_at: iso(now - ageH * HOUR), updated_at: iso(now - Math.min(ageH, 2) * HOUR),
    sla_due_at: slaH === null ? null : iso(now + slaH * HOUR), resolved_at: status === 'resolved' || status === 'closed' ? iso(now - HOUR) : null,
    description: `${subject}. Reported via ${channel}.`,
  });
  const support = id(9, 2);
  const ops = id(9, 3);
  // platform-default retention policies (tenant_id null); customer rows in core fixtures override these
  const defaults: [string, number, string, boolean][] = [
    ['events', 90, 'delete', true], ['clips', 30, 'delete', true], ['alerts', 365, 'delete', true], ['chat_messages', 180, 'delete', true],
    ['conversations', 90, 'delete', true], ['attendance', 730, 'anonymise', true], ['camera_status_changes', 180, 'delete', true], ['ai_usage', 400, 'delete', true],
    ['vehicles_seen', 90, 'anonymise', true], ['notifications', 180, 'delete', true], ['integration_runs', 90, 'delete', true], ['former_staff', 180, 'anonymise', true],
    ['audit_logs', 1095, 'delete', true], ['config_versions', 365, 'delete', false],
  ];
  defaults.forEach(([cls, days, action, enabled], i) =>
    db.retentionPolicies.push({ id: id(517, i + 1), tenant_id: null, data_class: cls, retention_days: days, action, enabled, updated_by: id(9, 1), created_at: iso(now - 120 * DAY), updated_at: iso(now - (10 + i * 3) * DAY) }));
  db.tickets.push(
    ticket(1, 1046, T_('ganesh'), 'Counter 2 overhead camera blurry after rain', 'camera', 'p3', 'open', 6, 18, support),
    ticket(2, 1047, T_('kovai'), 'Gate ANPR missing plates on lane 2 since morning', 'alerts', 'p2', 'pending_internal', 9, -1, ops, 'phone'),
    ticket(3, 1048, T_('velan'), 'Read-only mode: we paid by NEFT yesterday', 'billing', 'p1', 'open', 3, 1, null, 'whatsapp'),
    ticket(4, 1049, T_('marina'), 'Shadow-mode report: too many loitering alerts at yard', 'alerts', 'p3', 'open', 26, 22, support, 'web'),
    ticket(5, 1050, T_('pondy'), 'Add second owner phone for WhatsApp alerts', 'account', 'p4', 'resolved', 50, null, support, 'web'),
    ticket(6, 1051, T_('thanjai'), 'UPI AutoPay mandate failed again', 'billing', 'p2', 'pending_customer', 30, 40, support),
    ticket(7, 1052, T_('saravana'), 'Request: Tamil voice summary at 8 PM daily', 'feature', 'p4', 'open', 72, 96, null, 'web'),
  );
  const comment = (n: number, ticketN: number, author: string, body: string, internal: boolean, ageH: number) =>
    store.ticketComments.push({ id: id(511, n), ticket_id: id(506, ticketN), tenant_id: db.tickets.find((x) => x.id === id(506, ticketN))?.tenant_id ?? null, author_id: author, body, internal, attachment_keys: [], created_at: iso(now - ageH * HOUR) });
  comment(1, 2, id(515, 3),'Since 6 AM lane 2 is not reading any plates. Trucks are queueing.', false, 9);
  comment(2, 2, ops, 'Shard 1 shows lane 2 in keyframe-only mode (bandwidth). Checking with ISP.', true, 8);
  comment(3, 2, ops, 'We have raised the substream bitrate and asked the ISP to check the line. Plates should read again within the hour.', false, 6);
  comment(4, 3, id(515, 5), 'We paid ₹33,600 by NEFT yesterday, UTR 4410093. Please restore.', false, 3);
  comment(5, 1, support, 'Asked the dealer (Kongu CCTV) to clean the dome; shared the view-blocked snapshot.', true, 4);
  const core1042 = db.tickets.find((x) => x.number === 1042)?.id;
  if (core1042) {
    store.ticketComments.push(
      { id: id(511, 50), ticket_id: core1042, tenant_id: ctx.tenants.lakshmi, author_id: id(9, 4), body: 'லாக்கர் கேமரா காலை முதல் தெரியவில்லை. தயவுசெய்து பாருங்கள்.', internal: false, attachment_keys: [], created_at: iso(now - 4 * HOUR) },
      { id: id(511, 51), ticket_id: core1042, tenant_id: ctx.tenants.lakshmi, author_id: support, body: 'Tamper score 0.92 since 06:10. Technician visit suggested; checking in view-as.', internal: true, attachment_keys: [], created_at: iso(now - 3 * HOUR) },
    );
  }

  // ---- platform incidents ---------------------------------------------------------------------------------------
  db.incidents.push(
    { id: id(507, 1), kind: 'platform', title: 'Shard stream-gateway-1 spool growing (NATS reconnects)', priority: 'p2', status: 'investigating', started_at: iso(now - 50 * MIN), detected_at: iso(now - 48 * MIN), resolved_at: null,
      affected_services: ['stream-gateway', 'nats'], affected_tenant_ids: [T_('kovai'), T_('ganesh'), ctx.tenants.kaveri], description: 'Disk spool on shard 1 above 50 MB; P04 local spool engaged.', tenant_id: null, cert_in_reportable: false, commander_id: ops, created_at: iso(now - 48 * MIN), updated_at: iso(now - 20 * MIN) },
    { id: id(507, 2), kind: 'platform', title: 'Suspicious login attempts on support accounts', priority: 'p1', status: 'identified', started_at: iso(now - 3 * HOUR), detected_at: iso(now - 3 * HOUR), resolved_at: null,
      affected_services: ['gateway', 'auth'], affected_tenant_ids: [], description: 'Credential stuffing from 3 IP ranges; MFA blocked all attempts. CERT-In reportable within 6 hours.', tenant_id: null, cert_in_reportable: true, cert_in_reported_at: null, commander_id: id(9, 1), legal_hold: true, created_at: iso(now - 3 * HOUR), updated_at: iso(now - HOUR) },
    { id: id(507, 3), kind: 'platform', title: 'Vertex AI latency spike (fallback to Claude)', priority: 'p3', status: 'closed', started_at: iso(now - 4 * DAY), detected_at: iso(now - 4 * DAY), resolved_at: iso(now - 4 * DAY + 2 * HOUR),
      affected_services: ['ai-brain'], affected_tenant_ids: [ctx.tenants.lakshmi, T_('ganesh'), T_('saravana')], description: 'p95 verify latency 9.8 s; router failed over to Claude Haiku per policy.', tenant_id: null, postmortem_url: 'https://status.watchman.in/pm/2026-11-29', cert_in_reportable: false, created_at: iso(now - 4 * DAY), updated_at: iso(now - 3 * DAY) },
  );
  let tl = 85_000;
  const timeline = (incident: number, kind: string, body: string, minAgo: number, actor: string, data: Record<string, unknown> = {}) =>
    db.incidentTimeline.push({ id: ++tl, incident_id: id(507, incident), kind, body, internal: true, actor_id: actor, tenant_id: null, data: toJson(data), at: iso(now - minAgo * MIN) });
  timeline(1, 'detected', 'Alert: spool_bytes{shard="1"} > 50 MB for 5 min.', 48, ops);
  timeline(1, 'note', 'NATS cluster healthy; shard 1 sees TCP resets to nats-2. Draining shard 1 cameras to shard 0/2.', 30, ops);
  timeline(1, 'status', 'Status → investigating', 29, ops, { status: 'investigating' });
  timeline(2, 'detected', '1,840 failed logins across 6 support accounts in 20 minutes.', 180, id(9, 1));
  timeline(2, 'action', 'Blocked ranges at Cloudflare WAF; forced password reset for affected accounts.', 150, id(9, 1));
  timeline(2, 'note', 'No successful login (MFA). Preparing CERT-In report.', 70, id(9, 1));
  timeline(3, 'detected', 'verify p95 9.8 s; circuit opened for vertex_gemini.', 4 * 24 * 60, ops);
  timeline(3, 'resolved', 'Vertex recovered; circuit closed after 10 healthy probes.', 4 * 24 * 60 - 120, ops);
  timeline(3, 'postmortem', 'Post-mortem published', 3 * 24 * 60, ops, {
    summary: 'Vertex AI regional latency raised alert verification p95 to 9.8 s for 2 hours. The router failed over to Claude Haiku; no alert was delayed beyond the 30 s SLO.',
    impact: '3 customers; 412 verifications served by fallback; no missed alerts.',
    root_cause: 'Upstream capacity issue in asia-south1 (Google incident #24017).',
    timeline: '09:12 detected · 09:14 circuit open · 11:10 recovered · 11:20 circuit closed',
    actions: 'Lower circuit-open threshold to 5 s p95; add asia-south2 as a second Vertex region.',
  });

  // ---- feature flags (kill switches, tenant overrides) ------------------------------------------------------------
  const flag = (n: number, key: string, description: string, enabled: boolean, pct: number, tenantId: string | null, kill = false, expiresDays: number | null = null): T.FeatureFlag => ({
    id: id(508, n), key, description, enabled, rollout_percent: pct, tenant_id: tenantId, site_id: null, is_kill_switch: kill, value: null, expires_at: expiresDays === null ? null : iso(now + expiresDays * DAY), updated_by: id(9, 1), created_at: created, updated_at: iso(now - (n + 1) * DAY),
  });
  db.flags.push(
    flag(1, 'kill.whatsapp_outbound', 'Kill switch: stop all outbound WhatsApp (fallback to SMS/voice)', false, 100, null, true),
    flag(2, 'kill.vlm_verification', 'Kill switch: skip VLM verification and send alerts as unverified', false, 100, null, true),
    flag(3, 'alerts.clip_in_whatsapp', 'Attach a 6 s clip inside the WhatsApp alert (BL-03)', true, 25, null, false, 21),
    flag(4, 'alerts.clip_in_whatsapp', 'Attach a 6 s clip inside the WhatsApp alert (BL-03)', true, 100, T_('ganesh')),
    flag(5, 'search.semantic_events', 'Plain-language Tamil/English event search (VLM embeddings)', false, 0, T_('velan')),
    flag(6, 'operator.night_watch', 'Night Watch monitoring-centre console (BL-42)', true, 5, null, false, 45),
  );

  // ---- maintenance windows ---------------------------------------------------------------------------------------
  db.maintenance.push(
    { id: id(509, 1), tenant_id: T_('kovai'), site_id: db.sites.find((s) => s.tenant_id === T_('kovai'))?.id ?? null, camera_id: null, starts_at: iso(now - HOUR), ends_at: iso(now + 2 * HOUR), reason: 'Yard re-cabling by Kongu CCTV (cameras 5–8 offline)', allow_critical: true, created_by: ops, cancelled_at: null, created_at: iso(now - DAY), updated_at: iso(now - DAY) },
    { id: id(509, 2), tenant_id: T_('kovai'), site_id: db.sites.find((s) => s.tenant_id === T_('kovai'))?.id ?? null, camera_id: null, starts_at: iso(now + HOUR), ends_at: iso(now + 4 * HOUR), reason: 'DVR firmware upgrade (overlaps re-cabling)', allow_critical: false, created_by: ops, cancelled_at: null, created_at: iso(now - DAY), updated_at: iso(now - DAY) },
    { id: id(509, 3), tenant_id: T_('ganesh'), site_id: null, camera_id: null, starts_at: iso(now - 6 * DAY), ends_at: iso(now - 6 * DAY + 3 * HOUR), reason: 'Showroom renovation, all cameras', allow_critical: true, created_by: support, cancelled_at: null, created_at: iso(now - 8 * DAY), updated_at: iso(now - 6 * DAY) },
  );

  // ---- platform audit (tenant-null + new tenants only) ----------------------------------------------------------
  const a = (n: number, minAgo: number, actor: string, action: string, resourceType: string, resourceId: string | null, tenantId: string | null, details: Record<string, unknown>) =>
    db.audit.push({ id: id(510, n), tenant_id: tenantId, occurred_at: iso(now - minAgo * MIN), actor_id: actor, actor_type: 'user', action, resource_type: resourceType, resource_id: resourceId, actor_ip: '10.0.0.5', details: toJson(details), request_id: `req-${n}` });
  a(1, 35, id(9, 1), 'ai_config.update', 'ai_provider_configs', id(21, 1), null, { task: 'verify', reason: 'Vertex latency incident' });
  a(2, 90, support, 'support.impersonation.start', 'profiles', id(515, 3), T_('kovai'), { read_only: true, reason: 'Ticket WM-1047 lane 2 ANPR', expires_at: iso(now - 60 * MIN) });
  a(3, 61, support, 'support.impersonation.end', 'profiles', id(515, 3), T_('kovai'), {});
  a(4, 60 * 5, id(9, 1), 'tenant.status_changed', 'tenants', T_('velan'), T_('velan'), { from: 'grace', to: 'read_only', reason: 'P11 automatic: grace ended' });
  a(5, 60 * 26, ops, 'feature_flag.update', 'feature_flags', id(508, 3), null, { enabled: true, rollout: 25 });
  a(6, 60 * 30, id(9, 1), 'model.rollout', 'models', null, null, { model: 'tray-count v1.5', stage: 'canary', reason: 'Eval +3.1 pts recall' });
  a(7, 60 * 50, id(9, 1), 'plan.update', 'plans', db.plans[1]?.id ?? null, null, { price_paise: 149_900, effective: 'next cycle' });
  a(8, 60 * 72, ops, 'dlq.replay', 'dlq', null, null, { origin_prefix: 'wm.alert', replayed: 14 });
  a(9, 60 * 80, id(9, 1), 'tenant.create', 'tenants', T_('erode'), T_('erode'), { dealer_id: KONGU });
  a(10, 60 * 3, id(9, 1), 'emergency.trigger', 'emergencies', null, null, { scope: 'global', action: 'mute', reason: 'Drill — ended' });
};

export type { SeedCtx };
