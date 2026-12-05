/** Pure AI-cost aggregations (IST day buckets, per-customer rows, month projection). */
import type { Camera, Tenant } from '@/lib/api/types';
import type { AiUsageRow } from './ai-data';

export type CostWindow = 7 | 14 | 30;
const DAY = 86_400_000;
const IST = 330 * 60_000;

export interface CostDay {
  day: number;
  total: number;
  byKey: Record<string, number>;
}

/** Cost per IST calendar day for the last `days` days, split by provider / task. */
export function costByDayAndKey(rows: readonly AiUsageRow[], key: 'provider' | 'task', now: number, days: number): CostDay[] {
  const today = Math.floor((now + IST) / DAY);
  const out: CostDay[] = Array.from({ length: days }, (_, i) => ({ day: (today - (days - 1 - i)) * DAY - IST, total: 0, byKey: {} }));
  for (const u of rows) {
    const at = Date.parse(u.at ?? '');
    if (Number.isNaN(at)) continue;
    const idx = days - 1 - (today - Math.floor((at + IST) / DAY));
    if (idx < 0 || idx >= days) continue;
    const b = out[idx]!;
    const k = u[key] ?? 'unknown';
    const c = u.cost_paise ?? 0;
    b.total += c;
    b.byKey[k] = (b.byKey[k] ?? 0) + c;
  }
  return out;
}

/** Month-to-date spend (IST) extrapolated to the full calendar month. */
export function monthProjection(rows: readonly AiUsageRow[], now: number): number {
  const d = new Date(now + IST);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - IST;
  const daysInMonth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  const elapsed = Math.max((now - start) / DAY, 1 / 24);
  const mtd = rows.filter((u) => Date.parse(u.at ?? '') >= start).reduce((s, u) => s + (u.cost_paise ?? 0), 0);
  return (mtd / elapsed) * daysInMonth;
}

export interface CostRow {
  id: string;
  name: string;
  calls: number;
  cost: number;
  perCamera: number | null;
  fallbackRate: number;
  topTask: string;
}

export function costRows(rows: readonly AiUsageRow[], tenants: readonly Tenant[], cameras: readonly Pick<Camera, 'tenant_id'>[], now: number, days: number): CostRow[] {
  const since = now - days * DAY;
  return tenants.map((tn) => {
    const mine = rows.filter((u) => u.tenant_id === tn.id && Date.parse(u.at ?? '') >= since);
    const cost = mine.reduce((s, u) => s + (u.cost_paise ?? 0), 0);
    const camCount = cameras.filter((c) => c.tenant_id === tn.id).length;
    const tasks = new Map<string, number>();
    for (const u of mine) tasks.set(u.task ?? '', (tasks.get(u.task ?? '') ?? 0) + (u.cost_paise ?? 0));
    const topTask = [...tasks.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
    return {
      id: tn.id ?? '',
      name: tn.name ?? '',
      calls: mine.length,
      cost,
      perCamera: camCount ? cost / camCount : null,
      fallbackRate: mine.length ? mine.filter((u) => u.fallback_from).length / mine.length : 0,
      topTask,
    };
  });
}
