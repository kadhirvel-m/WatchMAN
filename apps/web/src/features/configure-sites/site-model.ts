/**
 * Site settings stored in the free-form `business_hours` and `address` objects. v1 wrote
 * `{open, close, days}`; v2 adds `windows`, `holidays` and `arming`, and keeps `open/close/days`
 * in step (first window) so older readers keep working. Contacts live in `address.contacts`.
 */
import { asArray, asNumber, asRecord, asString } from '@/lib/api/json';

const asBoolean = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
import type { ResponseOf } from '@/lib/api/types';
import { compressSlots, expandWindows, type DaySlot, type SpecialDay, type Window } from '@/features/configure-shared/week-editor';

export type Site = ResponseOf<'/sites/{id}', 'get'>;
export const SITE_KINDS = ['shop', 'showroom', 'warehouse', 'yard', 'hub', 'office', 'workshop'] as const;
export const CONNECTION_MODES = ['connector', 'port_forward', 'direct_fibre'] as const;
export const SITE_STATUSES = ['onboarding', 'shadow', 'active', 'paused', 'decommissioned'] as const;
export const TIMEZONES = ['Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Colombo', 'Asia/Kathmandu', 'UTC'] as const;
export type SiteKind = (typeof SITE_KINDS)[number];
export type ConnectionMode = (typeof CONNECTION_MODES)[number];
export type SiteStatus = (typeof SITE_STATUSES)[number];

export interface Arming {
  mode: 'auto' | 'manual';
  arm_after_min: number;
  disarm_before_min: number;
}
export interface SiteHours {
  slots: DaySlot[];
  holidays: SpecialDay[];
  arming: Arming;
}
export interface Contact {
  name: string;
  role: string;
  phone: string;
  escalation: boolean;
}
export interface Address {
  line1: string;
  line2: string;
  city: string;
  state: string;
  pincode: string;
  landmark: string;
}

export function readHours(raw: unknown): SiteHours {
  const r = asRecord(raw);
  const windows = asArray(r.windows)
    .map((w) => asRecord(w))
    .map((w) => ({ days: asArray(w.days).map((d) => asNumber(d) ?? 0).filter((d) => d >= 1 && d <= 7), start: asString(w.start), end: asString(w.end) }))
    .filter((w) => w.days.length && w.start && w.end);
  const legacy: Window[] = asString(r.open) && asString(r.close) ? [{ days: asArray(r.days).map((d) => asNumber(d) ?? 0).filter(Boolean), start: asString(r.open), end: asString(r.close) }] : [];
  const holidays = asArray(r.holidays).map((h) => asRecord(h)).map((h) => ({ date: asString(h.date), closed: asBoolean(h.closed) ?? true, start: asString(h.start) || undefined, end: asString(h.end) || undefined, note: asString(h.note) || undefined }));
  const a = asRecord(r.arming);
  return {
    slots: expandWindows(windows.length ? windows : legacy),
    holidays: holidays.map((h) => Object.fromEntries(Object.entries(h).filter(([, v]) => v !== undefined)) as unknown as SpecialDay),
    arming: { mode: asString(a.mode) === 'manual' ? 'manual' : 'auto', arm_after_min: asNumber(a.arm_after_min) ?? 15, disarm_before_min: asNumber(a.disarm_before_min) ?? 10 },
  };
}

export function writeHours(h: SiteHours, prev: unknown) {
  const windows = compressSlots(h.slots);
  const first = windows[0];
  return {
    ...asRecord(prev),
    open: first?.start ?? null,
    close: first?.end ?? null,
    days: first?.days ?? [],
    windows,
    holidays: h.holidays.map((s) => (s.closed ? { date: s.date, closed: true, ...(s.note ? { note: s.note } : {}) } : { date: s.date, closed: false, start: s.start, end: s.end, ...(s.note ? { note: s.note } : {}) })),
    arming: h.arming,
  };
}

export function readAddress(raw: unknown): Address {
  const r = asRecord(raw);
  return { line1: asString(r.line1), line2: asString(r.line2), city: asString(r.city), state: asString(r.state), pincode: asString(r.pincode), landmark: asString(r.landmark) };
}
export function readContacts(raw: unknown): Contact[] {
  return asArray(asRecord(raw).contacts)
    .map((c) => asRecord(c))
    .map((c) => ({ name: asString(c.name), role: asString(c.role), phone: asString(c.phone), escalation: asBoolean(c.escalation) ?? false }));
}
export const addressLine = (raw: unknown) => {
  const a = readAddress(raw);
  return [a.line1, a.city].filter(Boolean).join(', ');
};

/** Is the site open right now (in the site's timezone)? */
export function openNow(h: SiteHours, timeZone = 'Asia/Kolkata', at = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at);
  const wd = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(parts.find((p) => p.type === 'weekday')?.value ?? '') + 1;
  const m = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) * 60 + Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const date = new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
  const special = h.holidays.find((s) => s.date === date);
  const toMin = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
  if (special) return !special.closed && !!special.start && !!special.end && m >= toMin(special.start) && m < toMin(special.end);
  return h.slots.some((s) => {
    const a = toMin(s.start);
    const b = toMin(s.end);
    if (s.day === wd) return b > a ? m >= a && m < b : m >= a;
    const prev = wd === 1 ? 7 : wd - 1;
    return s.day === prev && b <= a && m < b;
  });
}
