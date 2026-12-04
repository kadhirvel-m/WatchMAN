/** Technician job model: one site-survey row per job; job meta lives in the checklist jsonb. Pure helpers, no React. */
import { asArray, asLocalized, asNumber, asRecord, asString } from '@/lib/api/json';
import type { SiteSurvey, TechJob } from '@/lib/api/types';

/** One item of site_surveys.checklist.items (jsonb). */
export interface SurveyItem {
  id: string;
  list: 'checklist' | 'install_steps';
  label: { en: string; ta?: string };
  done: boolean;
  note: string | null;
  required: boolean;
}

export function surveyItems(s: Pick<SiteSurvey, 'checklist'>): SurveyItem[] {
  return asArray(asRecord(s.checklist).items).flatMap((raw) => {
    const i = asRecord(raw);
    const id = asString(i.id);
    if (!id) return [];
    return [{ id, list: i.list === 'install_steps' ? 'install_steps' : 'checklist', label: asLocalized(i.label), done: i.done === true, note: typeof i.note === 'string' ? i.note : null, required: i.required === true }];
  });
}

export type Priority = 'urgent' | 'high' | 'normal' | 'low';
export interface Origin { type: 'recorder_health' | 'image_quality'; code: string; channel: number | null; camera: string | undefined; score: number | null; previous: number | null; ticket: number | null }
export interface Dvr { vendor: string; model: string; channels: number | null; host: string; firmware?: string }
export interface PartUsed { id: string; serial: string | null; name: string }
export interface Signature { name: string; signed_at: string; path: string }

export interface JobMeta {
  priority: Priority;
  windowMinutes: number | null;
  origin: Origin | null;
  dvr: Dvr | null;
  parts: PartUsed[];
  signature: Signature | null;
  camerasOk: number | null;
  cancelled: { reason: string; at: string } | null;
}

export function jobMeta(s: Pick<SiteSurvey, 'checklist'> | undefined): JobMeta {
  const m = asRecord(s?.checklist);
  const o = asRecord(m.origin);
  const d = asRecord(m.dvr);
  const sig = asRecord(m.signature);
  const c = asRecord(m.cancelled);
  const p = asString(m.priority);
  return {
    priority: p === 'urgent' || p === 'high' || p === 'low' ? p : 'normal',
    windowMinutes: asNumber(m.window_minutes) ?? null,
    origin: o.type === 'recorder_health' || o.type === 'image_quality' ? { type: o.type, code: asString(o.code), channel: asNumber(o.channel), camera: asString(o.camera_name) || undefined, score: asNumber(o.score), previous: asNumber(o.previous_score), ticket: asNumber(o.ticket_number) } : null,
    dvr: asString(d.vendor) || asString(d.model) ? { vendor: asString(d.vendor), model: asString(d.model), channels: asNumber(d.channels) ?? null, host: asString(d.host), firmware: asString(d.firmware) || undefined } : null,
    parts: asArray(m.parts).map((x) => { const r = asRecord(x); return { id: asString(r.id), serial: asString(r.serial) || null, name: asString(r.name) }; }).filter((x) => x.id),
    signature: asString(sig.path) ? { name: asString(sig.name), signed_at: asString(sig.signed_at), path: asString(sig.path) } : null,
    camerasOk: asNumber(m.cameras_ok) ?? null,
    cancelled: asString(c.reason) ? { reason: asString(c.reason), at: asString(c.at) } : null,
  };
}

/** Checklist jsonb with some meta fields replaced (keeps unknown keys). */
export function withMeta(s: Pick<SiteSurvey, 'checklist'>, patch: Record<string, unknown>): Record<string, unknown> {
  return { ...asRecord(s.checklist), ...patch };
}

export const PRIORITY_TONE: Record<Priority, 'danger' | 'warning' | 'neutral' | 'info'> = { urgent: 'danger', high: 'warning', normal: 'neutral', low: 'info' };
export const STATUS_TONE: Record<TechJob['status'], 'info' | 'warning' | 'success' | 'neutral'> = { assigned: 'info', in_progress: 'warning', submitted: 'success', completed: 'success', cancelled: 'neutral' };

export type Bucket = 'today' | 'upcoming' | 'done';
/** IST day bucket of a job. Finished and cancelled jobs are "done"; overdue open jobs count as today. */
export function bucketOf(j: TechJob, now: number): Bucket {
  if (j.status === 'completed' || j.status === 'submitted' || j.status === 'cancelled') return 'done';
  const at = typeof j.scheduled_for === 'string' ? Date.parse(j.scheduled_for) : Number.NaN;
  if (Number.isNaN(at)) return 'today';
  const day = (x: number) => new Date(x + 330 * 60_000).toISOString().slice(0, 10);
  return day(at) <= day(now) ? 'today' : 'upcoming';
}

/** 0.6 Mbps sustained upload per analysed camera (docs/05-architecture.md §2). */
export function uploadSufficient(uploadMbps: number, cameras: number): boolean {
  return cameras > 0 && uploadMbps >= cameras * 0.6;
}
export const ETAG = (s: Pick<SiteSurvey, 'updated_at'>) => `"${s.updated_at ?? ''}"`;

/** Pseudo coordinates (0–100) for the stylised city map. */
export const CITY_PINS: Record<string, [number, number]> = { chennai: [78, 28], coimbatore: [22, 62], tiruppur: [30, 60], hosur: [52, 36], madurai: [48, 82], salem: [42, 50], trichy: [56, 64] };
export function pinFor(address: string | null | undefined): [number, number] {
  const a = (address ?? '').toLowerCase();
  for (const [city, xy] of Object.entries(CITY_PINS)) if (a.includes(city)) return xy;
  if (/nagar|mylapore|t\. nagar|anna/.test(a)) return CITY_PINS.chennai!;
  if (/peelamedu/.test(a)) return CITY_PINS.coimbatore!;
  return [60, 50];
}
