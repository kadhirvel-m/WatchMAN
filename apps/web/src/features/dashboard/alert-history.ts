'use client';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api/client';
import type { Severity } from '@/lib/api/types';
import type { ChartDatum } from '@/components/ds/charts';
import { SEVERITY_ORDER, asSeverity } from '@/components/wm/severity';

/** Compact alert row used for client-side aggregation (the contract has no time-series endpoint yet). */
export interface AlertPoint {
  id: string;
  at: number;
  severity: Severity;
  status: string;
  siteId: string | null;
  cameraId: string | null;
  ruleId: string;
  ackSeconds: number | null;
}

const PAGE = 200;
const MAX_PAGES = 12;

/** Every alert raised in the last `days` days (cursor-paged GET /alerts), newest first. */
export function useAlertHistory(days = 30, enabled = true) {
  return useQuery({
    queryKey: ['alert-history', days],
    enabled,
    staleTime: 60_000,
    refetchInterval: 120_000,
    queryFn: async (): Promise<AlertPoint[]> => {
      const from = new Date(Date.now() - days * 86_400_000).toISOString();
      const out: AlertPoint[] = [];
      let cursor: string | undefined;
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = await api.alerts({ from, limit: PAGE, ...(cursor ? { cursor } : {}) });
        for (const a of page.items) {
          const at = Date.parse(a.created_at ?? '');
          if (!a.id || Number.isNaN(at)) continue;
          const ack = a.acknowledged_at ? Math.round((Date.parse(a.acknowledged_at) - at) / 1000) : null;
          out.push({ id: a.id, at, severity: asSeverity(a.severity), status: a.status ?? 'open', siteId: a.site_id ?? null, cameraId: a.camera_id ?? null, ruleId: a.rule_id ?? '', ackSeconds: ack !== null && ack >= 0 ? ack : null });
        }
        cursor = page.next_cursor;
        if (!cursor) break;
      }
      return out;
    },
  });
}

export type RangeKey = '24h' | '7d' | '30d';
export const RANGES: Record<RangeKey, { ms: number; buckets: number; bucketMs: number }> = {
  '24h': { ms: 86_400_000, buckets: 24, bucketMs: 3_600_000 },
  '7d': { ms: 7 * 86_400_000, buckets: 28, bucketMs: 6 * 3_600_000 },
  '30d': { ms: 30 * 86_400_000, buckets: 30, bucketMs: 86_400_000 },
};

export interface Bucket {
  start: number;
  total: number;
  by: Record<Severity, number>;
  falseAlarms: number;
  ack: number[];
}

/** Fixed-width buckets ending at `now` (oldest first). */
export function bucketize(points: readonly AlertPoint[], range: RangeKey, now: number, offsetMs = 0): Bucket[] {
  const { buckets, bucketMs } = RANGES[range];
  const end = now - offsetMs;
  const start = end - buckets * bucketMs;
  const out: Bucket[] = Array.from({ length: buckets }, (_, i) => ({ start: start + i * bucketMs, total: 0, by: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, falseAlarms: 0, ack: [] }));
  for (const p of points) {
    if (p.at < start || p.at >= end) continue;
    const b = out[Math.min(Math.floor((p.at - start) / bucketMs), buckets - 1)]!;
    b.total += 1;
    b.by[p.severity] += 1;
    if (p.status === 'false_alarm') b.falseAlarms += 1;
    if (p.ackSeconds !== null) b.ack.push(p.ackSeconds);
  }
  return out;
}

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export interface PeriodStats {
  total: number;
  falseRate: number | null;
  medianAck: number | null;
  by: Record<Severity, number>;
}

export function periodStats(buckets: readonly Bucket[]): PeriodStats {
  const total = buckets.reduce((s, b) => s + b.total, 0);
  const fa = buckets.reduce((s, b) => s + b.falseAlarms, 0);
  const by = { critical: 0, high: 0, medium: 0, low: 0, info: 0 } as Record<Severity, number>;
  for (const b of buckets) for (const s of SEVERITY_ORDER) by[s] += b.by[s];
  return { total, falseRate: total ? fa / total : null, medianAck: median(buckets.flatMap((b) => b.ack)), by };
}

export function toChartData(buckets: readonly Bucket[], label: (b: Bucket) => string, title: (b: Bucket) => string): ChartDatum[] {
  return buckets.map((b) => ({ label: label(b), title: title(b), ...b.by }));
}
