'use client';
/**
 * Formatting helpers shared by the monitor screens (durations, sizes, hashes, IST day keys).
 * Everything that reaches the screen goes through next-intl's formatter so Tamil gets Tamil units.
 */
import { useFormatter, type DateTimeFormatOptions, type NumberFormatOptions } from 'next-intl';
import { formatPaise } from '@/lib/utils';

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
const IST = 330 * MINUTE;

/** yyyy-mm-dd of an instant in IST (the tenant time zone, P14). */
export function istDay(ms: number): string {
  return new Date(ms + IST).toISOString().slice(0, 10);
}
/** Midnight IST (as epoch ms) of the day containing `ms`. */
export function istMidnight(ms: number): number {
  return Math.floor((ms + IST) / DAY) * DAY - IST;
}
export const isoAt = (ms: number) => new Date(ms).toISOString();

export function shortHash(h: string | null | undefined, n = 12): string {
  if (!h) return '—';
  return h.length > n ? `${h.slice(0, n)}…` : h;
}

/** Safe image/video URL for <img>/<video>: https, or an inline data: image (mock snapshots). */
export function safeMediaUrl(url: string | null | undefined, allowData = true): string | null {
  if (!url) return null;
  if (allowData && /^data:image\/(svg\+xml|jpeg|png|webp)[;,]/i.test(url)) return url;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** Mock gateway media hosts never resolve; treat them as "no playable stream" so the UI falls back gracefully. */
export function isPlayableStream(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.hostname.endsWith('.mock.watchman.in');
  } catch {
    return false;
  }
}

export function useFmt() {
  const f = useFormatter();
  const num = (n: number, opts?: NumberFormatOptions) => f.number(n, opts);
  const unit = (n: number, u: 'second' | 'minute' | 'hour' | 'day') => f.number(n, { style: 'unit', unit: u, unitDisplay: 'short', maximumFractionDigits: 0 });
  return {
    num,
    pct: (x: number | null | undefined, digits = 0) => (x === null || x === undefined || Number.isNaN(x) ? '—' : f.number(x, { style: 'percent', maximumFractionDigits: digits })),
    inr: (paise: number | null | undefined, locale = 'en') => (paise === null || paise === undefined ? '—' : formatPaise(paise, locale)),
    /** 45 s · 12 min · 3 hr 20 min · 2 days */
    duration: (seconds: number | null | undefined) => {
      if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
      const s = Math.max(0, Math.round(seconds));
      if (s < 60) return unit(s, 'second');
      const m = Math.round(s / 60);
      if (m < 60) return unit(m, 'minute');
      const h = Math.floor(m / 60);
      if (h < 48) return m % 60 ? `${unit(h, 'hour')} ${unit(m % 60, 'minute')}` : unit(h, 'hour');
      return unit(Math.round(h / 24), 'day');
    },
    bytes: (b: number | null | undefined) => {
      if (b === null || b === undefined) return '—';
      const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'] as const;
      let v = b;
      let i = 0;
      while (v >= 1024 && i < units.length - 1) {
        v /= 1024;
        i++;
      }
      return f.number(v, { style: 'unit', unit: units[i], unitDisplay: 'short', maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 });
    },
    date: (iso: string | null | undefined, opts: DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }) => (iso ? f.dateTime(new Date(iso), opts) : '—'),
    time: (iso: string | null | undefined) => (iso ? f.dateTime(new Date(iso), { hour: '2-digit', minute: '2-digit', hour12: false }) : '—'),
    dateTime: (iso: string | null | undefined) => (iso ? f.dateTime(new Date(iso), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'),
  };
}

/** Rule id → readable fallback ("jewellery.counter.tray_out_too_long" → "Tray out too long"). */
export function humanizeRule(ruleId: string | null | undefined): string {
  const last = (ruleId ?? '').split('.').pop() ?? '';
  const s = last.replace(/_/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : '—';
}
