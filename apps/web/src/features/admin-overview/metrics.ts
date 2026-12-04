/** Pure platform KPI maths for the admin overview (unit-tested in metrics.test.ts). */
import type { AiUsage, Alert, AlertDelivery, Camera } from '@/lib/api/types';

export const SLO_SECONDS = 30;
export const FALSE_ALARM_TARGET_PER_DAY = 2;
const DAY = 86_400_000;

export function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx]!;
}

/** Event → first delivered message latency per alert, in seconds. */
export function deliveryLatencies(alerts: Alert[], deliveries: AlertDelivery[]): number[] {
  const first = new Map<string, number>();
  for (const d of deliveries) {
    if (!d.alert_id || !(d.status === 'delivered' || d.status === 'read' || d.status === 'sent')) continue;
    const at = Date.parse(d.at ?? d.created_at ?? '');
    if (Number.isNaN(at)) continue;
    const prev = first.get(d.alert_id);
    if (prev === undefined || at < prev) first.set(d.alert_id, at);
  }
  const out: number[] = [];
  for (const a of alerts) {
    const at = first.get(a.id ?? '');
    const start = Date.parse(a.event_started_at ?? a.created_at ?? '');
    if (at === undefined || Number.isNaN(start)) continue;
    out.push(Math.max(0, (at - start) / 1000));
  }
  return out;
}

export interface CameraFalseAlarms {
  cameraId: string;
  tenantId: string | null;
  perDay: number;
  total: number;
}

/** False alarms per camera per day over `days`, worst first. */
export function falseAlarmsPerCamera(alerts: Alert[], now: number, days = 7): CameraFalseAlarms[] {
  const since = now - days * DAY;
  const m = new Map<string, CameraFalseAlarms>();
  for (const a of alerts) {
    if (a.status !== 'false_alarm' || !a.camera_id) continue;
    if (Date.parse(a.created_at ?? '') < since) continue;
    const cur = m.get(a.camera_id) ?? { cameraId: a.camera_id, tenantId: a.tenant_id ?? null, perDay: 0, total: 0 };
    cur.total += 1;
    m.set(a.camera_id, cur);
  }
  return [...m.values()].map((x) => ({ ...x, perDay: x.total / days })).sort((a, b) => b.perDay - a.perDay);
}

export function countDelivered(deliveries: AlertDelivery[], now: number, windowMs = DAY) {
  let delivered = 0;
  let failed = 0;
  for (const d of deliveries) {
    const at = Date.parse(d.at ?? d.created_at ?? '');
    if (Number.isNaN(at) || now - at > windowMs) continue;
    if (d.status === 'failed') failed += 1;
    else if (d.status === 'delivered' || d.status === 'read' || d.status === 'sent') delivered += 1;
  }
  return { delivered, failed, rate: delivered + failed ? delivered / (delivered + failed) : null };
}

/** AI spend per IST day (oldest → newest) for the last `days` days, in paise. */
export function aiCostByDay(usage: AiUsage[], now: number, days = 14): { day: number; paise: number }[] {
  const IST = 330 * 60_000;
  const today = Math.floor((now + IST) / DAY);
  const buckets = Array.from({ length: days }, (_, i) => ({ day: (today - (days - 1 - i)) * DAY - IST, paise: 0 }));
  for (const u of usage) {
    const at = Date.parse(u.at ?? '');
    if (Number.isNaN(at)) continue;
    const idx = days - 1 - (today - Math.floor((at + IST) / DAY));
    if (idx >= 0 && idx < days) buckets[idx]!.paise += u.cost_paise ?? 0;
  }
  return buckets;
}

export function cameraStates(cameras: Pick<Camera, 'status'>[]) {
  const out = { online: 0, degraded: 0, offline: 0, tampered: 0, auth_failed: 0, unreachable: 0 };
  for (const c of cameras) {
    const s = (c.status ?? 'offline') as keyof typeof out;
    if (s in out) out[s] += 1;
    else out.offline += 1;
  }
  return out;
}
