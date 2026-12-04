/** Pure helpers of the dealer portal (no React): pipeline maths, commission / payout maths, status tones. */
import type { Commission, DealerLead, DealerLeadStatus, Tenant } from '@/lib/api/types';

export const LEAD_STAGES = ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'] as const satisfies readonly DealerLeadStatus[];
export const OPEN_STAGES = ['new', 'contacted', 'qualified', 'proposal'] as const;
export type Tone = 'neutral' | 'brand' | 'gold' | 'success' | 'warning' | 'danger' | 'info';

export const LEAD_TONE: Record<DealerLeadStatus, Tone> = { new: 'info', contacted: 'neutral', qualified: 'brand', proposal: 'gold', won: 'success', lost: 'danger' };

/** Indicative monthly fee per camera (paise) used for pipeline value: Pro plan list price. */
export const PER_CAMERA_PAISE = 149_900;
/** TDS on commission, Income-tax Act s.194H (2 % from 1 Oct 2024). */
export const TDS_RATE = 0.02;

export const leadStatus = (l: Pick<DealerLead, 'status'>): DealerLeadStatus => (LEAD_STAGES as readonly string[]).includes(l.status ?? '') ? (l.status as DealerLeadStatus) : 'new';
export const isOpenLead = (l: Pick<DealerLead, 'status'>) => (OPEN_STAGES as readonly string[]).includes(leadStatus(l));

/** Follow-up is overdue when its time has passed on an open lead. */
export function followUpState(l: Pick<DealerLead, 'status' | 'next_follow_up_at'>, now: number): 'overdue' | 'today' | 'upcoming' | 'none' {
  if (!isOpenLead(l) || !l.next_follow_up_at) return 'none';
  const t = Date.parse(l.next_follow_up_at);
  if (Number.isNaN(t)) return 'none';
  if (t < now) return 'overdue';
  return t - now < 24 * 3_600_000 ? 'today' : 'upcoming';
}

export function pipelineValuePaise(leads: readonly DealerLead[]): number {
  return leads.filter(isOpenLead).reduce((s, l) => s + (l.est_cameras ?? 0) * PER_CAMERA_PAISE, 0);
}

/** Win rate over closed leads (won / (won + lost)); null when nothing is closed yet. */
export function winRate(leads: readonly DealerLead[]): number | null {
  const won = leads.filter((l) => leadStatus(l) === 'won').length;
  const lost = leads.filter((l) => leadStatus(l) === 'lost').length;
  return won + lost ? won / (won + lost) : null;
}

export function normaliseBusiness(name: string): string {
  return name.toLowerCase().normalize('NFKD').replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]+/g, ' ').replace(/\b(pvt|ltd|private|limited|llp|the|and|co)\b/g, '').replace(/\s+/g, ' ').trim();
}

/** Existing lead with (nearly) the same business name in the same city — "duplicate business" warning. */
export function findDuplicate(leads: readonly DealerLead[], name: string, city: string, exceptId?: string): DealerLead | undefined {
  const n = normaliseBusiness(name);
  if (n.length < 3) return undefined;
  return leads.find((l) => l.id !== exceptId && normaliseBusiness(l.business_name ?? '') === n && (!city || !l.city || l.city.toLowerCase() === city.trim().toLowerCase()));
}

export type CommissionStatus = 'accrued' | 'approved' | 'paid';
export const commissionStatus = (c: Pick<Commission, 'status'>): CommissionStatus => (c.status === 'paid' || c.status === 'approved' ? c.status : 'accrued');
export const tdsOf = (paise: number) => Math.round(paise * TDS_RATE);

export interface Payout {
  ref: string;
  paidAt: string;
  gross: number;
  tds: number;
  net: number;
  lines: Commission[];
}

/** Paid commissions grouped by bank transfer reference (one payout per NEFT batch). */
export function payoutsOf(rows: readonly Commission[]): Payout[] {
  const m = new Map<string, Payout>();
  for (const c of rows) {
    if (commissionStatus(c) !== 'paid') continue;
    const ref = c.payout_ref ?? `—${c.paid_at ?? ''}`;
    const p = m.get(ref) ?? { ref, paidAt: c.paid_at ?? '', gross: 0, tds: 0, net: 0, lines: [] };
    p.gross += c.amount_paise ?? 0;
    p.lines.push(c);
    if ((c.paid_at ?? '') > p.paidAt) p.paidAt = c.paid_at ?? '';
    m.set(ref, p);
  }
  return [...m.values()].map((p) => ({ ...p, tds: tdsOf(p.gross), net: p.gross - tdsOf(p.gross) })).sort((a, b) => b.paidAt.localeCompare(a.paidAt));
}

/** Indian financial year label of a date (Apr–Mar), e.g. "FY 2026-27". */
export function financialYear(iso: string): string {
  const d = new Date(iso);
  const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`;
}

export type TenantState = 'active' | 'shadow' | 'grace' | 'read_only' | 'paused' | 'suspended' | 'other';
export const tenantState = (t: Pick<Tenant, 'status'>): TenantState =>
  (['active', 'shadow', 'grace', 'read_only', 'paused', 'suspended'] as const).find((s) => s === t.status) ?? 'other';
export const TENANT_TONE: Record<TenantState, Tone> = { active: 'success', shadow: 'info', grace: 'warning', read_only: 'danger', paused: 'neutral', suspended: 'danger', other: 'neutral' };
/** Customers that need the dealer's attention (billing grace, read-only, or shadow mode about to end). */
export function needsAttention(t: Tenant, now: number): boolean {
  const s = tenantState(t);
  if (s === 'grace' || s === 'read_only' || s === 'suspended') return true;
  return s === 'shadow' && Boolean(t.shadow_mode_until) && Date.parse(t.shadow_mode_until ?? '') - now < 3 * 86_400_000;
}

/** GSTIN: 2-digit state, PAN (5 letters, 4 digits, letter), entity, Z, checksum char. */
export const GSTIN_RE = /^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;

/** Google Maps directions link for an address. */
export const directionsUrl = (address: string) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;
