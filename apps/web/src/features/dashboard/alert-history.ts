'use client';
import type { Severity } from '@/lib/api/types';
import type { ChartDatum } from '@/components/ds/charts';
import { SEVERITY_ORDER } from '@/components/wm/severity';

/** Compact alert row; the dashboard now reads server aggregates (analytics.ts) — these pure helpers remain for tests and small local sets. */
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
