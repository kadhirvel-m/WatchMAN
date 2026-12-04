'use client';
import { useQueries } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';

export type Commission = ResponseOf<'/dealers/{id}/commissions', 'get'>['items'][number];
export type Dealer = ResponseOf<'/dealers', 'get'>['items'][number];

export const COMMISSION_STATUSES = ['accrued', 'approved', 'paid', 'on_hold', 'clawed_back'] as const;
export const COMMISSION_TONE: Record<string, 'neutral' | 'info' | 'success' | 'warning' | 'danger'> = { accrued: 'neutral', approved: 'info', paid: 'success', on_hold: 'warning', clawed_back: 'danger' };
export const DEALER_STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = { active: 'success', suspended: 'warning', terminated: 'danger' };

/** Commission rows of every dealer (no platform-wide endpoint exists; one call per dealer). */
export function useAllCommissions(dealers: Dealer[] | undefined) {
  const qs = useQueries({
    queries: (dealers ?? []).map((d) => ({ queryKey: ['dealer-commissions', d.id], queryFn: async () => (await api.dealer.commissions(d.id ?? '')).items, staleTime: 60_000 })),
  });
  return {
    data: dealers ? qs.flatMap((q) => q.data ?? []) : undefined,
    isPending: !dealers || qs.some((q) => q.isPending),
    error: qs.find((q) => q.error)?.error ?? null,
    refetch: () => qs.forEach((q) => void q.refetch()),
  };
}

export interface Payout {
  ref: string;
  dealerId: string;
  paidAt: string | null;
  amount: number;
  rows: number;
}

/** Payouts are commission rows grouped by payout reference. */
export function payoutsOf(rows: Commission[]): Payout[] {
  const m = new Map<string, Payout>();
  for (const r of rows) {
    if (r.status !== 'paid' || !r.payout_ref) continue;
    const cur = m.get(r.payout_ref) ?? { ref: r.payout_ref, dealerId: r.dealer_id ?? '', paidAt: r.paid_at ?? null, amount: 0, rows: 0 };
    cur.amount += r.amount_paise ?? 0;
    cur.rows += 1;
    if (r.paid_at && (!cur.paidAt || r.paid_at > cur.paidAt)) cur.paidAt = r.paid_at;
    m.set(r.payout_ref, cur);
  }
  return [...m.values()].sort((a, b) => (b.paidAt ?? '').localeCompare(a.paidAt ?? ''));
}

export const sumBy = (rows: Commission[], status: string) => rows.filter((r) => r.status === status).reduce((s, r) => s + (r.amount_paise ?? 0), 0);
