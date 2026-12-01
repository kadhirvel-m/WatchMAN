'use client';
import { useTranslations } from 'next-intl';
import { AlertOctagon, AlertTriangle, CheckCircle2, CircleDot, Info, KeyRound, Signal, SignalLow, Unplug, VideoOff, ShieldAlert } from 'lucide-react';
import type { AlertStatus, CameraStatus, Severity } from '@/lib/api/types';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

const SEV_CLASS: Record<Severity, string> = {
  info: 'bg-sev-info/10 text-sev-info',
  low: 'bg-sev-low/10 text-sev-low',
  medium: 'bg-sev-medium/12 text-sev-medium',
  high: 'bg-sev-high/12 text-sev-high',
  critical: 'bg-sev-critical/12 text-sev-critical',
};
const SEV_ICON: Record<Severity, typeof Info> = { info: Info, low: CircleDot, medium: AlertTriangle, high: AlertTriangle, critical: AlertOctagon };

export const SEV_BAR: Record<Severity, string> = {
  info: 'bg-sev-info',
  low: 'bg-sev-low',
  medium: 'bg-sev-medium',
  high: 'bg-sev-high',
  critical: 'bg-sev-critical',
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  const t = useTranslations('severity');
  const Icon = SEV_ICON[severity];
  return (
    <Badge className={cn('border-transparent', SEV_CLASS[severity])}>
      <Icon aria-hidden />
      {t(severity)}
    </Badge>
  );
}

const CAM: Record<CameraStatus, { tone: 'success' | 'warning' | 'danger' | 'neutral'; icon: typeof Signal }> = {
  online: { tone: 'success', icon: Signal },
  degraded: { tone: 'warning', icon: SignalLow },
  offline: { tone: 'neutral', icon: VideoOff },
  tampered: { tone: 'danger', icon: ShieldAlert },
  auth_failed: { tone: 'danger', icon: KeyRound },
  unreachable: { tone: 'neutral', icon: Unplug },
};

export function CameraStatusBadge({ status }: { status: CameraStatus }) {
  const t = useTranslations('cameraStatus');
  const { tone, icon: Icon } = CAM[status];
  return (
    <Badge tone={tone}>
      <Icon aria-hidden />
      {t(status)}
    </Badge>
  );
}

const ALERT_TONE: Record<AlertStatus, 'danger' | 'neutral' | 'success' | 'warning' | 'info' | 'primary'> = {
  open: 'danger',
  acknowledged: 'primary',
  false_alarm: 'neutral',
  real_incident: 'warning',
  escalated: 'warning',
  resolved: 'success',
};

export function AlertStatusBadge({ status }: { status: AlertStatus }) {
  const t = useTranslations('alertStatus');
  return (
    <Badge tone={ALERT_TONE[status]}>
      {status === 'resolved' || status === 'acknowledged' ? <CheckCircle2 aria-hidden /> : null}
      {t(status)}
    </Badge>
  );
}
