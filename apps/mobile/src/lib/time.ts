import type { TFunction } from 'i18next';

/** Asia/Kolkata is UTC+05:30 with no DST, so a fixed offset is exact (P14: store UTC, display IST). */
const IST_OFFSET_MIN = 330;

const pad = (n: number) => String(n).padStart(2, '0');

export function toIstParts(iso: string): { y: number; mo: number; d: number; h: number; mi: number } | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const dt = new Date(ms + IST_OFFSET_MIN * 60_000);
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate(), h: dt.getUTCHours(), mi: dt.getUTCMinutes() };
}

/** "01-12-2026 16:00 IST" */
export function formatIst(iso: string | null | undefined): string {
  const p = iso ? toIstParts(iso) : null;
  if (!p) return '—';
  return `${pad(p.d)}-${pad(p.mo)}-${p.y} ${pad(p.h)}:${pad(p.mi)} IST`;
}

/** Today's date in IST as YYYY-MM-DD. */
export function istDate(now: number = Date.now(), offsetDays = 0): string {
  const dt = new Date(now + IST_OFFSET_MIN * 60_000 + offsetDays * 86_400_000);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

export function formatRelative(iso: string, t: TFunction, now: number = Date.now()): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return t('time.justNow');
  const m = Math.round(s / 60);
  if (m < 60) return t('time.minutesAgo', { count: m });
  const h = Math.round(m / 60);
  if (h < 24) return t('time.hoursAgo', { count: h });
  return formatIst(iso);
}
