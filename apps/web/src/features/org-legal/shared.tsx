'use client';
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Gavel, Unlock } from 'lucide-react';
import { useCameras, useSites } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { useStaffList, type LegalHold } from '@/features/org-shared/queries';

export const HOLD_SCOPES = ['camera', 'site', 'staff', 'records', 'tenant'] as const;
export type HoldScope = (typeof HOLD_SCOPES)[number];

export const isActive = (h: Pick<LegalHold, 'released_at'>) => !h.released_at;

export function HoldBadge({ hold }: { hold: Pick<LegalHold, 'released_at'> }) {
  const t = useTranslations('legalHolds.status');
  return isActive(hold) ? (
    <Badge size="sm" tone="warning"><Gavel aria-hidden />{t('active')}</Badge>
  ) : (
    <Badge size="sm" tone="neutral"><Unlock aria-hidden />{t('released')}</Badge>
  );
}

/** Resolves what a hold covers ("Mylapore · Entrance cam", "Revathi S", "3 records") from the ids it carries. */
export function useHoldTarget() {
  const t = useTranslations('legalHolds');
  const sites = useSites();
  const cameras = useCameras();
  const staff = useStaffList();
  const maps = useMemo(
    () => ({
      site: new Map((sites.data ?? []).map((s) => [s.id ?? '', s.name ?? ''])),
      camera: new Map((cameras.data ?? []).map((c) => [c.id ?? '', c.name ?? ''])),
      staff: new Map((staff.data ?? []).map((s) => [s.id ?? '', s.full_name ?? ''])),
    }),
    [sites.data, cameras.data, staff.data],
  );
  return (h: LegalHold): string => {
    switch (h.scope) {
      case 'tenant':
        return t('target.tenant');
      case 'site':
        return maps.site.get(h.site_id ?? '') || t('target.unknown');
      case 'camera':
        return [maps.site.get(h.site_id ?? ''), maps.camera.get(h.camera_id ?? '')].filter(Boolean).join(' · ') || t('target.unknown');
      case 'staff':
        return maps.staff.get(h.staff_id ?? '') || t('target.unknown');
      case 'records':
        return t('target.records', { count: h.record_ids?.length ?? 0 });
      default:
        return '—';
    }
  };
}
