/**
 * Narrowing helpers for `jsonb` columns, which the contract types as "any JSON value".
 * They never throw: malformed data degrades to an empty value so one bad row cannot break a page.
 */
import type { Localized, Locale } from './types';

export type JsonRecord = Record<string, unknown>;

export function asRecord(v: unknown): JsonRecord {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as JsonRecord) : {};
}

export function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

export function asString(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : fallback;
}

export function asNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** `{en, ta}` object or plain string → Localized. */
export function asLocalized(v: unknown): Localized {
  if (typeof v === 'string') return { en: v };
  const r = asRecord(v);
  const en = asString(r.en);
  const ta = typeof r.ta === 'string' ? r.ta : undefined;
  return ta === undefined ? { en } : { en, ta };
}

export function pickLocale(v: unknown, locale: Locale | string): string {
  const l = asLocalized(v);
  return (locale === 'ta' ? l.ta || l.en : l.en || l.ta) ?? '';
}

/** Polygon as stored in zones.polygon ([[x,y], …]). Invalid points are dropped. */
export function asPolygon(v: unknown): [number, number][] {
  return asArray(v).flatMap((p) => {
    const a = asArray(p);
    const x = asNumber(a[0]);
    const y = asNumber(a[1]);
    return x === null || y === null ? [] : [[x, y] as [number, number]];
  });
}

/** Stores a structured value in a contract `jsonb` field (typed as "any JSON value"). */
export function toJson(v: unknown): import('./types').JsonValue {
  return v as import('./types').JsonValue;
}

/** A free-form JSON object in a request body (the contract types `type: object` without properties). */
export function bodyObject(v: Record<string, unknown>): Record<string, never> {
  return v as Record<string, never>;
}
