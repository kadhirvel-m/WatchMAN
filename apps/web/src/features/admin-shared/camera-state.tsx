'use client';
import { useTranslations } from 'next-intl';
import { Badge, StatusDot, type StatusTone } from '@/components/ds/badge';

/** Camera / stream states and the failure mode (docs/enterprise/failure-modes.md) each one stands for. */
export const CAMERA_STATE: Record<string, { tone: StatusTone; badge: 'success' | 'warning' | 'danger' | 'neutral' | 'info'; codes: string[] }> = {
  online: { tone: 'ok', badge: 'success', codes: [] },
  degraded: { tone: 'warning', badge: 'warning', codes: ['V03', 'V04', 'V09'] },
  tampered: { tone: 'error', badge: 'danger', codes: ['V05'] },
  auth_failed: { tone: 'error', badge: 'danger', codes: ['V02'] },
  unreachable: { tone: 'error', badge: 'danger', codes: ['V01', 'V12'] },
  offline: { tone: 'offline', badge: 'neutral', codes: ['V01', 'V12'] },
};
export const CAMERA_STATES = Object.keys(CAMERA_STATE);

export function CameraStateBadge({ status, withCode = true }: { status: string | null | undefined; withCode?: boolean }) {
  const t = useTranslations('adminKit.camera');
  const s = status && CAMERA_STATE[status] ? status : 'offline';
  const meta = CAMERA_STATE[s]!;
  return (
    <Badge size="sm" tone={meta.badge} className="gap-1.5">
      <StatusDot tone={meta.tone} />
      {t.has(s) ? t(s) : s}
      {withCode && meta.codes.length ? <span className="font-mono text-[10px] opacity-75">{meta.codes[0]}</span> : null}
    </Badge>
  );
}
