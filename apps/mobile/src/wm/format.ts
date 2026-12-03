import type { TFunction } from 'i18next';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { pickLocalized } from '@/i18n';

type L = { en: string; ta?: string | undefined } | null | undefined;

/** Picks the {en, ta} variant for the active language. */
export function useLoc() {
  const { i18n } = useTranslation();
  return useCallback((v: L, fallback = '') => (v ? pickLocalized(v, i18n.language) : fallback), [i18n.language]);
}

/** Human label for a rule id: translated when known, otherwise "jewellery.counter.unattended" → "Counter unattended". */
export function ruleLabel(ruleId: string | null | undefined, t: TFunction): string {
  if (!ruleId) return '—';
  const key = `rules.${ruleId.replace(/\./g, '_')}`;
  const v = t(key, { defaultValue: '' });
  if (v) return v;
  const tail = ruleId.split('.').slice(1).join(' ').replace(/_/g, ' ');
  return tail.charAt(0).toUpperCase() + tail.slice(1);
}

export const pct = (n: number | null | undefined, digits = 0) => (n === null || n === undefined ? '—' : `${(n * (n <= 1 ? 100 : 1)).toFixed(digits)}%`);

export function bytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.round(n / 1e3)} KB`;
}

export function rupees(paise: number): string {
  return `₹${Math.round(paise / 100).toLocaleString('en-IN')}`;
}

export function duration(seconds: number | null | undefined, t: TFunction): string {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 60) return t('time.seconds', { count: Math.round(seconds) });
  if (seconds < 3600) return t('time.minutes', { count: Math.round(seconds / 60) });
  return t('time.hours', { count: Math.round(seconds / 3600) });
}
