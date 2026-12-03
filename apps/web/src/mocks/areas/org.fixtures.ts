/**
 * Mock fixtures owned by the `org` area. Runs once at the end of createMockDb() (and on every test DB reset).
 * Append rows to existing tables (db.alerts, db.incidents, …) or keep new tables in `areaStore(db, 'org', init)`.
 * Keep it deterministic: derive timestamps from ctx.now and ids from ctx.id(group, n).
 *
 * id groups (docs/ui-rebuild/SCREENS.md §3): 8400–8499
 *   8401 users · 8402 memberships · 8403 roles · 8404 staff · 8405 consents · 8406 invoices · 8407 invoice lines
 *   8408 payments · 8409 data requests · 8410 legal holds · 8411 tickets · 8412 ticket comments · 8413 audit
 *   8414 attendance
 */
import type * as T from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import type { MockDb, MockUser } from '../fixtures';
import { areaStore, type AreaSeed, type SeedCtx } from './store';

/**
 * Deterministic UUID for the org id block. `ctx.id(group, n)` pads the group to 3 digits (8401 would give a
 * 5-digit segment, not a UUID), so the 4-digit block number is used as the 4th UUID segment directly.
 */
export const oid = (group: number, n: number) => `00000000-0000-4000-${group}-${String(n).padStart(12, '0')}`;

export interface OrgStore {
  invoiceLines: T.Schemas['InvoiceLines'][];
  legalHolds: T.Schemas['LegalHolds'][];
  comments: T.Schemas['SupportTicketComments'][];
  attendance: T.Schemas['Attendance'][];
  /** Seeded payment history (kept apart from db.payments so the admin ledger starts empty). */
  payments: T.Payment[];
  /** staff id → number of enrolled face templates (vision-worker state, not in the contract). */
  faceTemplates: Record<string, number>;
}

export const orgStore = (db: MockDb) =>
  areaStore<OrgStore>(db, 'org', () => ({ invoiceLines: [], legalHolds: [], comments: [], attendance: [], payments: [], faceTemplates: {} }));

const ago = (now: number, min: number) => new Date(now - min * 60_000).toISOString();
const ahead = (now: number, min: number) => new Date(now + min * 60_000).toISOString();
const HOUR = 60;
const DAY = 24 * HOUR;
const sha = (seed: string) => Array.from({ length: 64 }, (_, i) => '0123456789abcdef'[(seed.charCodeAt(i % seed.length) + i * 11) % 16]).join('');
const dateOnly = (now: number, daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString().slice(0, 10);

export const ORG_USER_IDS = {
  kavitha: 1, arjun: 2, deepa: 3, muthu: 4, shalini: 5, ramesh: 6, imran: 7,
} as const;

function users(c: SeedCtx): MockUser[] {
  const u = (n: number, email: string, phone: string, name: string, role: MockUser['role'], tenant: string, locale: T.Locale): MockUser => ({
    id: oid(8401, n), email, phone, full_name: name, role, tenant_id: tenant, dealer_id: null, locale,
  });
  return [
    u(1, 'kavitha@lakshmijewellers.in', '+919840110021', 'Kavitha Raman', 'tenant_admin', c.tenants.lakshmi, 'ta'),
    u(2, 'arjun@lakshmijewellers.in', '+919840110022', 'Arjun Pillai', 'site_manager', c.tenants.lakshmi, 'en'),
    u(3, 'ca.deepa@srinivasan-associates.in', '+919840110023', 'Deepa Srinivasan (CA)', 'auditor', c.tenants.lakshmi, 'en'),
    u(4, 'muthu@lakshmijewellers.in', '+919840110024', 'Muthukumar S', 'viewer', c.tenants.lakshmi, 'ta'),
    u(5, 'shalini@kaveri-logistics.in', '+919840220031', 'Shalini Krishnan', 'tenant_admin', c.tenants.kaveri, 'en'),
    u(6, 'ramesh@kaveri-logistics.in', '+919840220032', 'Ramesh Gowda', 'site_manager', c.tenants.kaveri, 'en'),
    u(7, 'imran@kaveri-logistics.in', '+919840220033', 'Imran Basha', 'viewer', c.tenants.kaveri, 'ta'),
  ];
}

export const seed: AreaSeed = (db, c) => {
  const now = c.now;
  const L = c.tenants.lakshmi;
  const K = c.tenants.kaveri;
  const store = orgStore(db);

  // ---------------- people ----------------
  const extra = users(c);
  db.users.push(...extra);
  const m = (n: number, userN: number, role: string, scope: 'tenant' | 'site', tenant: string, site: string | null, expiresInMin: number | null) => ({
    id: oid(8402, n), user_id: oid(8401, userN), role_key: role, scope_type: scope, tenant_id: tenant, site_id: site, dealer_id: null,
    expires_at: expiresInMin === null ? null : ahead(now, expiresInMin),
  });
  db.memberships.push(
    m(1, 1, 'tenant_admin', 'tenant', L, null, null),
    m(2, 2, 'site_manager', 'site', L, c.sites.mylapore, null),
    m(3, 3, 'auditor', 'tenant', L, null, 5 * DAY), // temporary access for the statutory audit
    m(4, 4, 'night_supervisor', 'site', L, c.sites.tnagar, null),
    m(5, 5, 'tenant_admin', 'tenant', K, null, null),
    m(6, 6, 'site_manager', 'site', K, c.sites.peelamedu, null),
    m(7, 7, 'gate_supervisor', 'site', K, c.sites.peelamedu, 2 * DAY),
  );
  db.roles.push({
    id: oid(8403, 1), key: 'gate_supervisor', name: 'Gate supervisor', description: 'Gate ledger, vehicle log and alert acknowledgement at the gate',
    is_system: false, tenant_id: K, allowed_scopes: ['site'], permissions: ['alert:read', 'alert:ack', 'camera:read', 'camera:live_view', 'vehicle:read', 'event:read'],
    created_at: ago(now, 40 * DAY), updated_at: ago(now, 3 * DAY), deleted_at: null,
  });
  db.roles.push({
    id: oid(8403, 2), key: 'accounts_clerk', name: 'Accounts clerk', description: 'Read invoices and payments; raise support tickets',
    is_system: false, tenant_id: L, allowed_scopes: ['tenant'], permissions: ['billing:read', 'support_ticket:read', 'support_ticket:create'],
    created_at: ago(now, 20 * DAY), updated_at: ago(now, 20 * DAY), deleted_at: null,
  });

  // ---------------- staff ----------------
  const created = ago(now, 120 * DAY);
  const staff = (n: number, tenant: string, site: string, name: string, designation: string, phone: string, code: string, mode: string, active = true, leftDaysAgo: number | null = null): T.StaffMember => ({
    id: oid(8404, n), tenant_id: tenant, site_id: site, full_name: name, designation, phone_e164: phone, phone_masked: `+91 ••••• ${phone.slice(-5)}`, employee_code: code,
    attendance_mode: mode, active, joined_on: dateOnly(now, 400 - n * 20), left_on: leftDaysAgo === null ? null : dateOnly(now, leftDaysAgo), created_at: created, updated_at: ago(now, n * 90),
  });
  db.staff.push(
    staff(1, L, c.sites.tnagar, 'Revathi Subramanian', 'Senior sales — Gold', '+919840015531', 'LJ-105', 'face'),
    staff(2, L, c.sites.mylapore, 'Karthikeyan M', 'Locker room attendant', '+919840015532', 'LJ-106', 'pin'),
    staff(3, L, c.sites.tnagar, 'Fathima Begum', 'Billing executive', '+919840015533', 'LJ-107', 'manual'),
    staff(4, L, c.sites.tnagar, 'Selvam P', 'Night watchman', '+919840015534', 'LJ-099', 'manual', false, 45),
    staff(5, K, c.sites.peelamedu, 'Ganesan R', 'Gate supervisor', '+919840025541', 'KL-201', 'face'),
    staff(6, K, c.sites.peelamedu, 'Saravanan K', 'Forklift operator', '+919840025542', 'KL-202', 'face'),
    staff(7, K, c.sites.peelamedu, 'Manoj Kumar', 'Loader — Dock 2', '+919840025543', 'KL-203', 'manual'),
    staff(8, K, c.sites.peelamedu, 'Priyanka D', 'Dispatch clerk', '+919840025544', 'KL-204', 'pin'),
  );
  const consent = (n: number, tenant: string, staffId: string, purpose: string, status: string, method: string, grantedAgo: number, withdrawnAgo: number | null, locale = 'ta', version = '2026-01'): T.StaffConsent => ({
    id: oid(8405, n), tenant_id: tenant, staff_id: staffId, purpose, method, status, notice_version: version, notice_locale: locale,
    granted_at: ago(now, grantedAgo), withdrawn_at: withdrawnAgo === null ? null : ago(now, withdrawnAgo), withdrawal_reason: withdrawnAgo === null ? null : 'Prefers PIN attendance',
    evidence_key: method === 'signed_paper' ? `${tenant}/consents/${staffId}/${purpose}.pdf` : null, expires_at: null, recorded_by: c.id(9, 4), created_at: ago(now, grantedAgo), updated_at: ago(now, withdrawnAgo ?? grantedAgo),
  });
  db.staffConsents.push(
    consent(1, L, oid(8404, 1), 'face_attendance', 'granted', 'signed_paper', 30 * DAY, null),
    consent(2, L, c.id(12, 1), 'monitoring_notice', 'granted', 'signed_paper', 60 * DAY, null),
    consent(3, L, c.id(12, 1), 'whatsapp_contact', 'granted', 'whatsapp', 59 * DAY, null),
    consent(4, L, oid(8404, 2), 'face_attendance', 'withdrawn', 'e_sign', 50 * DAY, 3 * HOUR, 'ta', '2025-07'),
    consent(5, L, c.id(12, 3), 'monitoring_notice', 'granted', 'in_app', 20 * DAY, null, 'en'),
    consent(6, K, oid(8404, 5), 'face_attendance', 'granted', 'e_sign', 25 * DAY, null, 'en'),
    consent(7, K, oid(8404, 6), 'face_attendance', 'granted', 'signed_paper', 24 * DAY, null),
    consent(8, K, oid(8404, 7), 'monitoring_notice', 'granted', 'signed_paper', 24 * DAY, null),
  );
  store.faceTemplates[c.id(12, 1)] = 3;
  store.faceTemplates[c.id(12, 2)] = 4;
  store.faceTemplates[oid(8404, 1)] = 2;
  store.faceTemplates[oid(8404, 2)] = 3; // withdrawn 3 h ago: deletion due within 24 h (P10)
  store.faceTemplates[oid(8404, 5)] = 5;
  store.faceTemplates[oid(8404, 6)] = 3;

  // attendance (last 14 days) for a few staff
  let an = 0;
  const mark = (tenant: string, site: string, staffId: string, day: number, inH: number, outH: number, source: string, camera: string | null, confidence: number | null) => {
    an += 1;
    const date = new Date(now - day * 86_400_000);
    const ymd = date.toISOString().slice(0, 10);
    const at = (h: number) => new Date(`${ymd}T${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}:00+05:30`).toISOString();
    store.attendance.push({ id: oid(8414, an), tenant_id: tenant, site_id: site, staff_id: staffId, work_date: ymd, first_in_at: at(inH), last_out_at: day === 0 ? null : at(outH), source, camera_id: camera, confidence, marked_by: source === 'manual' ? c.id(9, 5) : null, note: null, created_at: at(inH), updated_at: at(outH) });
  };
  const counterCam = db.cameras.find((x) => x.tenant_id === L)?.id ?? null;
  const gateCam = db.cameras.find((x) => x.tenant_id === K)?.id ?? null;
  for (let d = 0; d < 14; d++) {
    if (d % 7 === 6) continue; // weekly off
    mark(L, c.sites.tnagar, c.id(12, 1), d, 9.8 + (d % 3) * 0.1, 20.5, 'face', counterCam, 0.93);
    mark(L, c.sites.tnagar, c.id(12, 2), d, 10.1, 21, d < 3 ? 'face' : 'face', counterCam, 0.9);
    mark(L, c.sites.tnagar, oid(8404, 1), d, 9.9, 20.8, 'face', counterCam, 0.95);
    mark(L, c.sites.mylapore, oid(8404, 2), d, 9.5, 20, d === 0 ? 'manual' : 'face', d === 0 ? null : counterCam, d === 0 ? null : 0.88);
    mark(L, c.sites.tnagar, c.id(12, 3), d, 10, 19.5, 'manual', null, null);
    mark(K, c.sites.peelamedu, oid(8404, 5), d, 7.9, 18.2, 'face', gateCam, 0.94);
    mark(K, c.sites.peelamedu, oid(8404, 6), d, 8.1, 17.9, 'face', gateCam, 0.91);
  }

  // ---------------- billing ----------------
  const pro = db.plans.find((p) => p.code === 'pro');
  const starter = db.plans.find((p) => p.code === 'starter');
  const ent = db.plans.find((p) => p.code === 'enterprise');
  if (starter) Object.assign(starter, { max_cameras: 4, description: 'Alerts on WhatsApp for one small shop' });
  if (pro) Object.assign(pro, { max_cameras: 32, description: 'Counter, safe and staff analytics for showrooms' });
  if (ent) Object.assign(ent, { max_cameras: 200, retention_days: 365, min_term_months: 12, description: 'Chains and warehouses: ERP, SSO, evidence packs' });
  const lakSub = db.subscriptions.find((s) => s.tenant_id === L);
  if (lakSub) Object.assign(lakSub, { min_term_end: ahead(now, 75 * DAY) });

  const inv = (n: number, tenant: string, sub: string, number: string, period: [string, string], issued: string, due: string, subtotal: number, paid: number, status: string, customer: string, gstin: string | null, igst = false): T.Invoice => ({
    id: oid(8406, n), tenant_id: tenant, subscription_id: sub, number, period_start: period[0], period_end: period[1], issue_date: issued, due_date: due,
    subtotal_paise: subtotal, discount_paise: 0, taxable_paise: subtotal, cgst_paise: igst ? 0 : Math.round(subtotal * 0.09), sgst_paise: igst ? 0 : Math.round(subtotal * 0.09), igst_paise: igst ? Math.round(subtotal * 0.18) : 0,
    total_paise: Math.round(subtotal * 1.18), amount_paid_paise: paid, status, currency: 'INR', gst_rate_bps: 1800, customer_legal_name: customer, customer_gstin: gstin,
    supplier_gstin: '33AABCW7788K1Z2', supplier_state_code: '33', place_of_supply: igst ? '29' : '33', reverse_charge: false, irn: status === 'draft' || status === 'void' ? null : sha(number).slice(0, 64),
    billing_address: toJson({ line1: tenant === L ? '42 Usman Road, T. Nagar' : 'SIDCO Industrial Estate, Peelamedu', city: tenant === L ? 'Chennai' : 'Coimbatore', state: 'Tamil Nadu', pincode: tenant === L ? '600017' : '641004' }),
    notes: null, pdf_sha256: null, pdf_storage_key: null, created_at: ago(now, 10 * DAY), updated_at: ago(now, 2 * DAY),
  });
  const ls = lakSub?.id ?? c.id(35, 1);
  const ks = db.subscriptions.find((s) => s.tenant_id === K)?.id ?? c.id(35, 2);
  const lakName = 'Lakshmi Jewellers Pvt Ltd';
  db.invoices.push(
    inv(1, L, ls, 'WM/2026-27/00121', ['2026-08-01', '2026-08-31'], '2026-09-01', '2026-09-08', 1_499_000, Math.round(1_499_000 * 1.18), 'paid', lakName, '33AAACL1234F1Z5'),
    inv(2, L, ls, 'WM/2026-27/00098', ['2026-07-01', '2026-07-31'], '2026-08-01', '2026-08-08', 1_349_100, Math.round(1_349_100 * 1.18), 'paid', lakName, '33AAACL1234F1Z5'),
    inv(3, L, ls, 'WM/2026-27/00139-A', ['2026-11-15', '2026-11-30'], '2026-11-20', '2026-11-27', 299_800, 150_000, 'partially_paid', lakName, '33AAACL1234F1Z5'),
    inv(4, L, ls, 'WM/2026-27/00133', ['2026-10-01', '2026-10-31'], '2026-11-02', '2026-11-09', 120_000, 0, 'void', lakName, '33AAACL1234F1Z5'),
    inv(5, K, ks, 'WM/2026-27/00144', ['2026-11-01', '2026-11-30'], '2026-12-01', '2026-12-08', 1_199_400, 0, 'issued', 'Kaveri Logistics LLP', '29AAKFK4455M1Z8', true),
    inv(6, K, ks, 'WM/2026-27/00118', ['2026-10-01', '2026-10-31'], '2026-11-01', '2026-11-08', 1_199_400, Math.round(1_199_400 * 1.18), 'paid', 'Kaveri Logistics LLP', '29AAKFK4455M1Z8', true),
    inv(7, K, ks, 'WM/2026-27/00095', ['2026-09-01', '2026-09-30'], '2026-10-01', '2026-10-08', 1_199_400, 0, 'overdue', 'Kaveri Logistics LLP', '29AAKFK4455M1Z8', true),
  );
  // enrich the core Lakshmi invoices with GSTINs + addresses
  for (const i of db.invoices) {
    if (i.tenant_id === L && !i.customer_gstin) Object.assign(i, { customer_gstin: '33AAACL1234F1Z5', supplier_gstin: '33AABCW7788K1Z2', supplier_state_code: '33', billing_address: toJson({ line1: '42 Usman Road, T. Nagar', city: 'Chennai', state: 'Tamil Nadu', pincode: '600017' }) });
  }
  let ln = 0;
  for (const i of db.invoices) {
    if (i.tenant_id !== L && i.tenant_id !== K) continue;
    const plan = i.tenant_id === L ? pro : ent;
    const unit = plan?.price_paise ?? 149_900;
    const qty = Math.max(1, Math.floor((i.subtotal_paise ?? unit) / unit));
    const base = unit * qty;
    ln += 1;
    store.invoiceLines.push({ id: oid(8407, ln), tenant_id: i.tenant_id, invoice_id: i.id, plan_id: plan?.id ?? null, description: `${plan?.code === 'enterprise' ? 'Enterprise' : 'Pro'} plan — cameras (${i.period_start} to ${i.period_end})`, quantity: qty, unit_price_paise: unit, amount_paise: base, discount_paise: 0, sac_code: '998319', created_at: i.created_at });
    const rest = (i.subtotal_paise ?? 0) - base;
    if (rest > 0) {
      ln += 1;
      store.invoiceLines.push({ id: oid(8407, ln), tenant_id: i.tenant_id, invoice_id: i.id, plan_id: null, description: i.tenant_id === L ? 'Evidence pack add-on (court certificate)' : 'Extra gate lane (ANPR)', quantity: 1, unit_price_paise: rest, amount_paise: rest, discount_paise: 0, sac_code: '998319', created_at: i.created_at });
    }
  }
  const pay = (n: number, tenant: string, invoiceId: string, amount: number, status: string, method: string, provider: string, capturedAgo: number | null, failure: string | null = null, refunded = 0): T.Payment => ({
    id: oid(8408, n), tenant_id: tenant, invoice_id: invoiceId, subscription_id: tenant === L ? ls : ks, amount_paise: amount, status, method, provider, provider_payment_id: `pay_${sha(`p${n}`).slice(0, 14)}`,
    captured_at: capturedAgo === null ? null : ago(now, capturedAgo), failure_reason: failure, refunded_paise: refunded, created_at: ago(now, capturedAgo ?? 6 * DAY), updated_at: ago(now, capturedAgo ?? 6 * DAY),
  });
  const coreInv = (num: string) => db.invoices.find((i) => i.number === num)?.id ?? c.id(14, 2);
  store.payments.push(
    pay(1, L, coreInv('WM/2026-27/00141'), Math.round(1_499_000 * 1.18), 'captured', 'upi_autopay', 'razorpay', 32 * DAY),
    pay(2, L, coreInv('WM/2026-27/00142'), Math.round(1_499_000 * 1.18), 'captured', 'upi_autopay', 'razorpay', 62 * DAY),
    pay(3, L, oid(8406, 1), Math.round(1_499_000 * 1.18), 'captured', 'upi_autopay', 'razorpay', 92 * DAY),
    pay(4, L, oid(8406, 2), Math.round(1_349_100 * 1.18), 'captured', 'neft', 'manual', 122 * DAY),
    pay(5, L, oid(8406, 3), 150_000, 'captured', 'card', 'razorpay', 10 * DAY),
    pay(6, L, oid(8406, 3), 203_764, 'failed', 'upi_autopay', 'razorpay', null, 'Mandate debit declined: insufficient balance'),
    pay(7, L, oid(8406, 1), 35_400, 'refunded', 'upi_autopay', 'razorpay', 88 * DAY, null, 35_400),
    pay(8, K, oid(8406, 6), Math.round(1_199_400 * 1.18), 'captured', 'neft', 'manual', 30 * DAY),
    pay(9, K, oid(8406, 7), Math.round(1_199_400 * 1.18), 'failed', 'card', 'razorpay', null, 'Card expired'),
  );

  // ---------------- privacy ----------------
  const dr = (n: number, tenant: string, type: string, subject: string, subjectName: string, status: string, via: string, createdAgo: number, dueIn: number, extra: Partial<T.DataRequest> = {}): T.DataRequest => ({
    id: oid(8409, n), tenant_id: tenant, request_type: type, subject_type: subject, subject_name: subjectName, status, received_via: via, created_at: ago(now, createdAgo),
    due_at: ahead(now, dueIn), updated_at: ago(now, Math.max(createdAgo - 60, 1)), requested_by: c.id(9, 4), ...extra,
  });
  db.dataRequests.push(
    dr(1, L, 'access', 'visitor', 'Anand Krishnan', 'received', 'web', 2 * HOUR, 30 * DAY - 2 * HOUR, { description: 'QR intake from T. Nagar signage: wants footage of his visit on 28 Nov, 4–5 pm.', subject_phone_e164: '+919840331122', subject_phone_masked: '+91 ••••• 31122' }),
    dr(2, L, 'erasure', 'visitor', 'Sangeetha V', 'verified', 'whatsapp', 26 * DAY, 4 * DAY, { description: 'Asked to delete clips where she appears near the entrance.', verified_at: ago(now, 20 * DAY), verified_by: c.id(9, 4), verification_method: 'OTP to registered mobile + photo match by manager', subject_phone_masked: '+91 ••••• 77881' }),
    dr(3, L, 'correction', 'staff', 'Meena K', 'received', 'paper', 33 * DAY, -3 * DAY, { subject_staff_id: c.id(12, 1), description: 'Name spelt wrongly on attendance export.' }),
    dr(4, L, 'grievance', 'contact', 'Rajesh N', 'rejected', 'email', 15 * DAY, 15 * DAY, { rejection_reason: 'Not a data principal of this business (wrong shop).', completed_at: ago(now, 12 * DAY) }),
    dr(5, L, 'erasure', 'staff', 'Selvam P', 'verified', 'paper', 6 * DAY, 24 * DAY, { subject_staff_id: oid(8404, 4), description: 'Former night watchman: erase attendance and face data.', verified_at: ago(now, 5 * DAY), verified_by: c.id(9, 4), verification_method: 'Aadhaar last 4 + employee code' }),
    dr(6, K, 'export', 'staff', 'Manoj Kumar', 'received', 'mobile', 3 * DAY, 27 * DAY, { subject_staff_id: oid(8404, 7) }),
    dr(7, K, 'access', 'visitor', 'Driver — TN 38 BX 4412', 'completed', 'web', 20 * DAY, -10 * DAY, { completed_at: ago(now, 14 * DAY), certificate_sha256: sha('kcert'), verified_at: ago(now, 18 * DAY), verification_method: 'Driving licence shown at gate office' }),
  );

  const hold = (n: number, tenant: string, scope: string, reason: string, caseRef: string | null, createdAgo: number, released: number | null, extra: Partial<T.Schemas['LegalHolds']> = {}): T.Schemas['LegalHolds'] => ({
    id: oid(8410, n), tenant_id: tenant, scope, reason, case_ref: caseRef, created_at: ago(now, createdAgo), created_by: c.id(9, 4), updated_at: ago(now, released ?? createdAgo),
    released_at: released === null ? null : ago(now, released), released_by: released === null ? null : c.id(9, 4), camera_id: null, site_id: null, staff_id: null, record_ids: [], from_ts: null, to_ts: null, ...extra,
  });
  const lakCam = db.cameras.find((x) => x.tenant_id === L && x.site_id === c.sites.mylapore)?.id ?? null;
  store.legalHolds.push(
    hold(1, L, 'camera', 'Police complaint: chain snatching attempt outside Mylapore branch', 'CSR 412/2026 — Mylapore PS', 9 * DAY, null, { site_id: c.sites.mylapore, camera_id: lakCam, from_ts: ago(now, 10 * DAY), to_ts: ago(now, 9 * DAY + 20 * HOUR) }),
    hold(2, L, 'staff', 'Internal inquiry into missing 22k chain (staff dispute)', 'HR-2026-07', 6 * DAY, null, { staff_id: oid(8404, 4) }),
    hold(3, L, 'records', 'Insurance claim — New India Assurance', 'NIA/CLM/88213', 40 * DAY, 12 * DAY, { record_ids: db.alerts.filter((a) => a.tenant_id === L).slice(0, 3).map((a) => a.id ?? '').filter(Boolean) }),
    hold(4, K, 'site', 'Damaged consignment dispute with transporter', 'KL-DISP-031', 4 * DAY, null, { site_id: c.sites.peelamedu, from_ts: ago(now, 6 * DAY), to_ts: ago(now, 4 * DAY) }),
  );

  // ---------------- support ----------------
  const tk = (n: number, tenant: string, num: number, subject: string, category: string, priority: string, status: string, channel: string, createdAgo: number, slaIn: number | null, extra: Partial<T.SupportTicket> = {}): T.SupportTicket => ({
    id: oid(8411, n), number: num, tenant_id: tenant, subject, category, priority, status, channel, created_at: ago(now, createdAgo), updated_at: ago(now, Math.max(createdAgo - 90, 5)),
    sla_due_at: slaIn === null ? null : ahead(now, slaIn), opened_by: tenant === L ? c.id(9, 4) : c.id(9, 8), assignee_id: null, ...extra,
  });
  db.tickets.push(
    tk(1, L, 1046, 'GST invoice shows old billing address', 'billing', 'p3', 'pending_customer', 'web', 3 * DAY, 2 * DAY, { description: 'Our new registered office is at Usman Road. Please reissue November invoice.', assignee_id: c.id(9, 2) }),
    tk(2, L, 1047, 'Face attendance not marking Revathi after enrolment', 'camera', 'p2', 'open', 'whatsapp', 5 * HOUR, -30, { description: 'Enrolled 2 photos yesterday, attendance still manual today.' }),
    tk(3, L, 1033, 'Add WhatsApp group for Mylapore branch', 'alerts', 'p4', 'resolved', 'phone', 12 * DAY, null, { resolved_at: ago(now, 10 * DAY), assignee_id: c.id(9, 2) }),
    tk(4, L, 1021, 'Feature request: weekly gold tray report', 'feature', 'p4', 'closed', 'web', 40 * DAY, null, { resolved_at: ago(now, 30 * DAY) }),
    tk(5, K, 1044, 'Dock 2 camera offline after power cut', 'camera', 'p1', 'open', 'phone', 90, 150, { description: 'Since 6 am. UPS was replaced yesterday.', assignee_id: c.id(9, 2) }),
  );
  const cm = (n: number, ticket: string, tenant: string, author: string, body: string, minAgo: number, internal = false, attachments: string[] = []) => ({
    id: oid(8412, n), ticket_id: ticket, tenant_id: tenant, author_id: author, body, internal, attachment_keys: attachments, created_at: ago(now, minAgo),
  });
  const support = c.id(9, 2);
  const tLock = c.id(23, 1);
  store.comments.push(
    cm(1, tLock, L, c.id(9, 4), 'Locker camera at Mylapore shows "tampered" since morning. Nobody touched it.', 4 * HOUR, false, [`${L}/support/1042/locker-snapshot.jpg`]),
    cm(2, tLock, L, support, 'Thanks — we can see a 82% brightness drop. Sending technician Bala tomorrow 11 am.', 3 * HOUR),
    cm(3, tLock, L, support, 'Probably cobweb on the IR LED; check stream-gateway shard 3 logs before visit.', 3 * HOUR - 5, true),
    cm(4, tLock, L, c.id(9, 4), 'Okay, manager Senthil will be there.', 60),
    cm(5, oid(8411, 1), L, c.id(9, 4), 'Our new registered office is at 42 Usman Road. Please reissue the November invoice.', 3 * DAY),
    cm(6, oid(8411, 1), L, support, 'Updated the address on your account. Please confirm the GSTIN 33AAACL1234F1Z5 is unchanged so we can reissue.', 2 * DAY),
    cm(7, oid(8411, 2), L, c.id(9, 4), 'Enrolled 2 photos yesterday, attendance still manual today.', 5 * HOUR),
    cm(8, oid(8411, 5), K, c.id(9, 8), 'Dock 2 camera offline since 6 am after the power cut.', 90),
    cm(9, oid(8411, 5), K, support, 'Recorder answers ping but RTSP channel 4 refuses. Please power-cycle the PoE switch.', 40),
  );

  // ---------------- audit ----------------
  const au = (n: number, tenant: string, minAgo: number, actor: string | null, action: string, type: string, rid: string | null, details: Record<string, unknown>, ip = '49.204.11.20', actorType = 'user'): T.AuditEntry => ({
    id: oid(8413, n), tenant_id: tenant, occurred_at: ago(now, minAgo), actor_id: actor, actor_type: actorType, action, resource_type: type, resource_id: rid, actor_ip: ip,
    user_agent: actorType === 'user' ? 'Mozilla/5.0 (Android 14; Pixel 8) Chrome/131' : null, request_id: `req_${sha(`r${n}`).slice(0, 12)}`, trace_id: sha(`t${n}`).slice(0, 32),
    row_hash: sha(`row${n}${action}`), details: toJson(details),
  });
  const owner = c.id(9, 4);
  const mgr = c.id(9, 5);
  db.audit.push(
    au(1, L, 35, owner, 'member.invite', 'memberships', oid(8402, 3), { role: 'auditor', scope: 'tenant', expires_in_days: 5 }),
    au(2, L, 50, owner, 'staff_consent.withdraw', 'staff_consents', oid(8405, 4), { purpose: 'face_attendance', templates_scheduled_for_deletion: 3 }),
    au(3, L, 80, mgr, 'alert.false_alarm', 'alerts', db.alerts[2]?.id ?? null, { note: 'Customer trying rings, staff present' }),
    au(4, L, 3 * HOUR, owner, 'role.update', 'roles', c.id(13, 1), { added: ['emergency:trigger'], removed: [] }),
    au(5, L, 5 * HOUR, owner, 'invoice.pdf', 'invoices', c.id(14, 1), { sha256: sha('pdf') }),
    au(6, L, 7 * HOUR, support, 'support.impersonation.start', 'profiles', owner, { read_only: true, reason: 'Ticket WM-1047' }, '10.0.0.5'),
    au(7, L, 7 * HOUR - 4, owner, 'cameras.view', 'cameras', lakCam, { impersonated_by: support }, '10.0.0.5'),
    au(8, L, 9 * HOUR, owner, 'retention.update', 'tenants', L, { from: 90, to: 30, confirm_data_loss: true }),
    au(9, L, 26 * HOUR, mgr, 'evidence.export', 'evidence_packs', null, { clips: 3, sha256: sha('ev') }),
    au(10, L, 30 * HOUR, owner, 'legal_hold.place', 'legal_holds', oid(8410, 2), { scope: 'staff', case_ref: 'HR-2026-07' }),
    au(11, L, 2 * DAY, null, 'face_template.delete', 'staff', c.id(12, 4), { reason: 'consent_withdrawn', templates: 4 }, '127.0.0.1', 'system'),
    au(12, L, 2 * DAY + 3 * HOUR, owner, 'data_request.verify', 'data_requests', oid(8409, 2), { method: 'OTP to registered mobile' }),
    au(13, L, 3 * DAY, owner, 'auth.sign_in', 'profiles', owner, { method: 'password+totp' }),
    au(14, L, 3 * DAY + 2 * HOUR, mgr, 'zones.update', 'zones', null, { version: 3 }),
    au(15, L, 4 * DAY, owner, 'sso.update', 'tenants', L, { protocol: 'oidc', enabled: false }),
    au(16, L, 5 * DAY, owner, 'member.revoke', 'memberships', null, { role: 'viewer', user: 'Former manager' }),
    au(17, L, 6 * DAY, owner, 'subscription.plan_change', 'subscriptions', ls, { from: 'starter', to: 'pro' }),
    au(18, L, 8 * DAY, owner, 'api_key.create', 'api_keys', c.id(17, 1), { scopes: ['event:read', 'integration:write'] }),
    au(19, L, 9 * DAY, owner, 'legal_hold.place', 'legal_holds', oid(8410, 1), { scope: 'camera', case_ref: 'CSR 412/2026' }),
    au(20, L, 12 * DAY, owner, 'legal_hold.release', 'legal_holds', oid(8410, 3), { reason: 'Claim settled' }),
    au(21, K, 40, c.id(9, 8), 'alert.ack', 'alerts', null, {}),
    au(22, K, 6 * HOUR, c.id(9, 8), 'member.invite', 'memberships', oid(8402, 7), { role: 'gate_supervisor', scope: 'site' }),
    au(23, K, 2 * DAY, c.id(9, 8), 'legal_hold.place', 'legal_holds', oid(8410, 4), { scope: 'site' }),
    au(24, K, 3 * DAY, c.id(9, 8), 'staff.create', 'staff', oid(8404, 8), {}),
  );
};
