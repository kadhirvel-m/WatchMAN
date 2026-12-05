'use client';
/**
 * Dashboard aggregates from the server-side analytics operations (GET /analytics/alerts/timeseries + heatmap),
 * replacing the client-side aggregation over every alert (alert-history.ts `useAlertHistory`, kept only for its
 * pure bucket helpers). Server buckets are re-sliced into the dashboard's ranges:
 *  24h → last 24 hourly buckets, 7d → last 168 hourly buckets in 6-hour groups, 30d → last 30 daily buckets,
 * and the previous period is the equal slice before it.
 */
import { useMemo } from 'react';
import { useAlertHeatmap, useAlertTimeseries, type AlertTimeseries } from '@/lib/api/platform';
import type { Severity } from '@/lib/api/types';
import { SEVERITY_ORDER } from '@/components/wm/severity';
import { periodStats, type Bucket, type PeriodStats, type RangeKey } from './alert-history';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type ServerBucket = AlertTimeseries['buckets'][number];

function toBucket(group: readonly ServerBucket[]): Bucket {
  const by = { critical: 0, high: 0, medium: 0, low: 0, info: 0 } as Record<Severity, number>;
  let total = 0;
  let falseAlarms = 0;
  const ack: number[] = [];
  for (const b of group) {
    total += b.total;
    falseAlarms += b.false_alarms;
    for (const s of SEVERITY_ORDER) by[s] += b.counts[s] ?? 0;
    // the per-bucket median stands in for each acknowledgement in it (weighted median of medians)
    if (b.median_ack_seconds !== null && b.median_ack_seconds !== undefined) for (let i = 0; i < b.acknowledged; i++) ack.push(b.median_ack_seconds);
  }
  return { start: Date.parse(group[0]?.start ?? ''), total, by, falseAlarms, ack };
}

/** Group `rows` (oldest first) into consecutive chunks of `size`. */
function chunk<X>(rows: readonly X[], size: number): X[][] {
  const out: X[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}

export interface DashboardAnalytics {
  buckets: Bucket[];
  cur: PeriodStats;
  prev: PeriodStats | null;
  hourly: Bucket[];
  daily: Bucket[];
  heat: { at: string; severity: Severity }[];
  /** Alerts per rule id raised since `sinceMs` (from the hourly by-rule series, last 7 days). */
  ruleCount: (match: (ruleId: string) => boolean, sinceMs: number) => number;
  topRules: (sinceMs: number, n?: number) => [string, number][];
  isPending: boolean;
  error: unknown;
  hasData: boolean;
  refetch: () => void;
}

export function useDashboardAnalytics(range: RangeKey, siteId: string, now: number, enabled = true): DashboardAnalytics {
  // align the windows to the hour so the query keys stay stable for a minute-ticking `now`
  const end = Math.ceil(now / HOUR) * HOUR;
  const site = siteId ? { site_id: siteId } : {};
  const hourly = useAlertTimeseries({ bucket: 'hour', group_by: 'severity', from: new Date(end - 14 * DAY).toISOString(), to: new Date(end).toISOString(), ...site }, enabled);
  const daily = useAlertTimeseries({ bucket: 'day', group_by: 'severity', from: new Date(end - 30 * DAY).toISOString(), to: new Date(end).toISOString(), ...site }, enabled);
  const rules = useAlertTimeseries({ bucket: 'hour', group_by: 'rule', from: new Date(end - 7 * DAY).toISOString(), to: new Date(end).toISOString(), ...site }, enabled);
  const heat = useAlertHeatmap({ from: new Date(end - 7 * DAY).toISOString(), to: new Date(end).toISOString(), ...site }, enabled);

  return useMemo(() => {
    const h = hourly.data?.buckets ?? [];
    const d = daily.data?.buckets ?? [];
    let cur: Bucket[];
    let prev: Bucket[] | null;
    if (range === '24h') {
      cur = h.slice(-24).map((b) => toBucket([b]));
      prev = h.length >= 48 ? h.slice(-48, -24).map((b) => toBucket([b])) : null;
    } else if (range === '7d') {
      cur = chunk(h.slice(-168), 6).map(toBucket);
      prev = h.length >= 336 ? chunk(h.slice(-336, -168), 6).map(toBucket) : null;
    } else {
      cur = d.slice(-30).map((b) => toBucket([b]));
      prev = null;
    }
    // heat cells (weekday × hour, IST) → one synthetic point per alert on the matching day of the last 7 days
    const points: { at: string; severity: Severity }[] = [];
    for (const c of heat.data?.cells ?? []) {
      for (let back = 0; back < 7; back++) {
        const dayStart = end - 1 - back * DAY;
        const ist = new Date(dayStart + 330 * 60_000);
        if ((ist.getUTCDay() + 6) % 7 !== c.weekday) continue;
        const dayMidnightIst = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - 330 * 60_000;
        const at = new Date(dayMidnightIst + c.hour * HOUR + 30 * 60_000).toISOString();
        for (const s of SEVERITY_ORDER) for (let i = 0; i < (c.by_severity[s] ?? 0); i++) points.push({ at, severity: s });
        break;
      }
    }
    const rb = rules.data?.buckets ?? [];
    const ruleCount = (match: (r: string) => boolean, since: number) =>
      rb.filter((b) => Date.parse(b.start) >= since).reduce((n, b) => n + Object.entries(b.counts).reduce((m, [k, v]) => m + (match(k) ? v : 0), 0), 0);
    const topRules = (since: number, n = 4) => {
      const m = new Map<string, number>();
      for (const b of rb) if (Date.parse(b.start) >= since) for (const [k, v] of Object.entries(b.counts)) if (v) m.set(k, (m.get(k) ?? 0) + v);
      return [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
    };
    const first = hourly.error ?? daily.error ?? null;
    return {
      buckets: cur,
      cur: periodStats(cur),
      prev: prev ? periodStats(prev) : null,
      hourly: h.slice(-24).map((b) => toBucket([b])),
      daily: d.slice(-14).map((b) => toBucket([b])),
      heat: points,
      ruleCount,
      topRules,
      isPending: enabled && (hourly.isPending || daily.isPending),
      error: first,
      hasData: Boolean(hourly.data || daily.data),
      refetch: () => {
        void hourly.refetch();
        void daily.refetch();
        void rules.refetch();
        void heat.refetch();
      },
    };
  }, [hourly, daily, rules, heat, range, end, enabled]);
}
