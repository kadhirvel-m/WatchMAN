'use client';
import { useCallback } from 'react';
import { useTranslations } from 'next-intl';

/** "evidence_pack.create" → "Evidence pack create" (last resort for codes without a translation). */
export function humanizeAction(code: string | null | undefined): string {
  const s = (code ?? '').replace(/[._]/g, ' ').trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : '—';
}

/** Audit action code → human sentence ("alert.false_alarm" → "Marked as a false alarm"), in the UI language. */
export function useAuditLabel() {
  const t = useTranslations('monShared.audit');
  return useCallback(
    (code: string | null | undefined) => {
      const key = (code ?? '').replace(/\./g, '_');
      return key && t.has(key) ? t(key) : humanizeAction(code);
    },
    [t],
  );
}
