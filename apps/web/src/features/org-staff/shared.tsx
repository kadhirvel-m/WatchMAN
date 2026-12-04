'use client';
import { useTranslations } from 'next-intl';
import { ScanFace, ShieldCheck, ShieldOff } from 'lucide-react';
import type { StaffConsent } from '@/lib/api/types';
import { Badge } from '@/components/ds/badge';

export const PURPOSES = ['face_attendance', 'monitoring_notice', 'whatsapp_contact'] as const;
export type Purpose = (typeof PURPOSES)[number];
export const DELETION_WINDOW_MS = 24 * 3_600_000;

/** Latest consent per purpose (most recent grant or withdrawal wins). */
export function latestByPurpose(consents: readonly StaffConsent[]): Partial<Record<Purpose, StaffConsent>> {
  const out: Partial<Record<Purpose, StaffConsent>> = {};
  for (const c of consents) {
    const p = c.purpose as Purpose;
    const cur = out[p];
    if (!cur || String(c.updated_at ?? c.granted_at) > String(cur.updated_at ?? cur.granted_at)) out[p] = c;
  }
  return out;
}

export type FaceState = 'consented' | 'withdrawn' | 'none';
export function faceState(consents: readonly StaffConsent[]): FaceState {
  const c = latestByPurpose(consents).face_attendance;
  if (!c) return 'none';
  return c.status === 'granted' ? 'consented' : 'withdrawn';
}

/** When face templates must be gone after a withdrawal (P10: within 24 h). */
export const deletionDue = (c: StaffConsent | undefined) => (c?.withdrawn_at ? new Date(new Date(c.withdrawn_at).getTime() + DELETION_WINDOW_MS).toISOString() : null);

export function FaceConsentBadge({ state }: { state: FaceState }) {
  const t = useTranslations('staffV2.face');
  if (state === 'consented')
    return (
      <Badge size="sm" tone="success">
        <ScanFace aria-hidden />
        {t('consented')}
      </Badge>
    );
  if (state === 'withdrawn')
    return (
      <Badge size="sm" tone="warning">
        <ShieldOff aria-hidden />
        {t('withdrawn')}
      </Badge>
    );
  return (
    <Badge size="sm" tone="neutral">
      <ShieldCheck aria-hidden />
      {t('none')}
    </Badge>
  );
}
