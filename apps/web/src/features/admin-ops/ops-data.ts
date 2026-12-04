/** Pure helpers for platform operations screens. */
import type { ResponseOf } from '@/lib/api/types';

export type Capacity = ResponseOf<'/admin/system/capacity', 'get'>;
export type Fleet = ResponseOf<'/admin/stream-fleet', 'get'>;
export type Dlq = ResponseOf<'/admin/dlq', 'get'>;
export type WaTemplates = ResponseOf<'/admin/whatsapp/templates', 'get'>;

export const DLQ_PREFIX_RE = /^wm\.[a-z.]+$/;

/** Stable shard for a camera id (FNV-1a), mirroring stream-gateway's consistent assignment. */
export function shardOf(id: string, shards: number): number {
  if (shards <= 0) return 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % shards;
}

export type Tone = 'success' | 'warning' | 'danger' | 'neutral';
export const utilTone = (v: number | null | undefined, warn = 70, danger = 90): Tone => (v == null ? 'neutral' : v >= danger ? 'danger' : v >= warn ? 'warning' : 'success');
export const backlogTone = (pending: number): Tone => (pending > 5000 ? 'danger' : pending > 500 ? 'warning' : 'neutral');

/** Delivery stats by channel from alert_deliveries rows. */
export function deliveryStats(rows: readonly { channel?: string | null; status?: string | null }[]) {
  const m = new Map<string, { channel: string; total: number; delivered: number; failed: number }>();
  for (const r of rows) {
    const c = r.channel ?? 'unknown';
    const s = m.get(c) ?? { channel: c, total: 0, delivered: 0, failed: 0 };
    s.total += 1;
    if (r.status === 'failed') s.failed += 1;
    else if (r.status === 'delivered' || r.status === 'read' || r.status === 'sent') s.delivered += 1;
    m.set(c, s);
  }
  return [...m.values()].sort((a, b) => b.total - a.total);
}

export const bytes = (n: number | null | undefined) => {
  if (n == null) return '—';
  if (n < 1024) return `${n} B`;
  const u = ['KiB', 'MiB', 'GiB', 'TiB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 ? 0 : 1)} ${u[i]}`;
};
