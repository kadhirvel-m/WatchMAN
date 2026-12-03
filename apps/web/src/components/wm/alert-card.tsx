'use client';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Cctv, ShieldAlert, ShieldCheck, ShieldQuestion, ThumbsDown, TrendingUp } from 'lucide-react';
import { cn, localized } from '@/lib/utils';
import type { AckAction, Alert, AlertStatus, Severity } from '@/lib/api/types';
import { isMockMode } from '@/lib/env';
import { Time } from '@/components/common/time';
import { Badge, SeverityBadge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { SEVERITY_META, asSeverity } from './severity';
import { SimScene, sceneKind } from './sim-scene';

export type AlertLike = Pick<Alert, 'id' | 'severity' | 'status' | 'title' | 'site_id' | 'camera_id' | 'created_at' | 'unverified' | 'escalation_level' | 'collapsed_count'>;

const statusTone: Record<AlertStatus, 'danger' | 'success' | 'warning' | 'neutral' | 'gold' | 'info'> = {
  open: 'danger',
  acknowledged: 'success',
  escalated: 'gold',
  resolved: 'neutral',
  false_alarm: 'neutral',
  real_incident: 'warning',
  suppressed: 'neutral',
};

export function AlertStatusBadge({ status, size }: { status: string | null | undefined; size?: 'sm' | 'md' }) {
  const t = useTranslations('alertStatus');
  const s = (status ?? 'open') as AlertStatus;
  return (
    <Badge tone={statusTone[s] ?? 'neutral'} size={size} data-status={s}>
      {s === 'open' ? <span aria-hidden className="size-1.5 rounded-full bg-current" /> : null}
      {t.has(s) ? t(s) : s}
    </Badge>
  );
}

/** AI verification state. "Unverified" is a first-class state (A01): shown in gold, never hidden. */
export function VerificationBadge({ state, score, size = 'sm' }: { state: 'verified' | 'unverified' | 'pending' | 'skipped' | string; score?: number | null | undefined; size?: 'sm' | 'md' }) {
  const t = useTranslations('wm.verification');
  if (state === 'verified') {
    return (
      <Badge tone="brand" size={size}>
        <ShieldCheck aria-hidden />
        {t('verified')}
        {typeof score === 'number' ? <span className="tabular opacity-80">{Math.round(score * 100)}%</span> : null}
      </Badge>
    );
  }
  if (state === 'unverified') {
    return (
      <Badge tone="gold" size={size}>
        <ShieldAlert aria-hidden />
        {t('unverified')}
      </Badge>
    );
  }
  return (
    <Badge tone="outline" size={size}>
      <ShieldQuestion aria-hidden />
      {t(state === 'skipped' ? 'skipped' : 'pending')}
    </Badge>
  );
}

/** Alert thumbnail: simulated scene in mock mode; a neutral camera placeholder otherwise (list endpoints carry no snapshot URL). */
export function AlertThumb({ cameraKind, seed, severity, className }: { cameraKind?: string | null | undefined; seed: string; severity: Severity; className?: string }) {
  return (
    <div className={cn('relative aspect-video shrink-0 overflow-hidden rounded-md bg-video ring-1 ring-inset ring-white/10', className)} aria-hidden>
      {isMockMode ? (
        <SimScene kind={sceneKind(cameraKind)} seed={seed} time={4 + (seed.charCodeAt(seed.length - 1) % 9)} accent={`var(--chart-${severity})`} className="absolute inset-0 size-full" />
      ) : (
        <div className="bg-grid absolute inset-0 grid place-items-center text-white/40">
          <Cctv className="size-5" />
        </div>
      )}
    </div>
  );
}

export interface AlertCardProps {
  alert: AlertLike;
  siteName?: string;
  cameraName?: string;
  cameraKind?: string | null | undefined;
  /** verified | unverified | pending; defaults from `alert.unverified`. */
  verification?: { state: string; score?: number | null } | undefined;
  /** Inline quick actions (only shown for open alerts when provided). */
  onAction?: ((action: AckAction) => void) | undefined;
  pending?: boolean;
  href?: string;
  selected?: boolean;
  layout?: 'row' | 'stack';
  thumbnail?: ReactNode;
  className?: string;
}

/**
 * The alert unit used across triage lists: thumbnail, severity rail, title, where/when with a live
 * age, verification state and inline quick actions. The title is the link; actions are siblings so
 * the card never nests interactive elements.
 */
export function AlertCard({ alert, siteName, cameraName, cameraKind, verification, onAction, pending, href, selected, layout = 'row', thumbnail, className }: AlertCardProps) {
  const t = useTranslations('alerts');
  const tw = useTranslations('wm.alert');
  const locale = useLocale();
  const sev = asSeverity(alert.severity);
  const meta = SEVERITY_META[sev];
  const open = alert.status === 'open';
  const title = localized(alert.title, locale);
  const ver = verification ?? { state: alert.unverified ? 'unverified' : 'verified' };
  const to = href ?? `/alerts/${alert.id}`;
  return (
    <article
      data-testid="alert-card"
      data-severity={sev}
      data-status={alert.status}
      aria-label={title}
      className={cn(
        '@container group/alert relative min-w-0 overflow-hidden rounded-lg border border-border bg-surface transition-[border-color,background-color] duration-150 hover:border-border-strong hover:bg-surface-2/60',
        selected && 'border-primary/60 bg-accent/40',
        !open && 'opacity-80',
        className,
      )}
    >
      <span aria-hidden className={cn('absolute z-10', meta.solid, layout === 'stack' ? 'inset-x-0 top-0 h-1' : 'inset-y-0 start-0 w-1')} />
      <div className={cn('flex min-w-0 gap-3 p-2.5', layout === 'stack' ? 'flex-col pt-3' : 'ps-3.5')}>
        {thumbnail ?? <AlertThumb cameraKind={cameraKind} seed={alert.id ?? ''} severity={sev} className={layout === 'stack' ? 'w-full' : 'hidden w-[112px] self-start @md:block'} />}
        <div className="grid min-w-0 flex-1 content-between gap-2">
          <div className="grid min-w-0 gap-0.5">
            <h3 className="min-w-0 text-[13px] font-medium leading-5">
              <Link href={to} className="line-clamp-2 rounded-sm outline-none after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                {title}
              </Link>
            </h3>
            <p className="truncate text-xs text-muted-foreground">
              {[siteName, cameraName].filter(Boolean).join(' · ')}
              {siteName || cameraName ? <span className="text-faint"> · </span> : null}
              <Time value={alert.created_at ?? null} mode="relative" className="text-faint" />
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <SeverityBadge severity={sev} size="sm" />
              <VerificationBadge state={ver.state} score={ver.score} />
              {!open ? <AlertStatusBadge status={alert.status} size="sm" /> : null}
              {open && (alert.escalation_level ?? 0) > 1 ? (
                <Badge tone="gold" size="sm">
                  <TrendingUp aria-hidden />
                  {tw('level', { level: alert.escalation_level ?? 1 })}
                </Badge>
              ) : null}
              {(alert.collapsed_count ?? 0) > 0 ? (
                <Badge tone="outline" size="sm">
                  {tw('similar', { count: alert.collapsed_count ?? 0 })}
                </Badge>
              ) : null}
            </div>
            {open && onAction ? (
              <div className="relative z-10 ms-auto flex shrink-0 items-center gap-1">
                <IconButton label={t('actions.false_alarm')} size="xs" variant="ghost" disabled={pending} onClick={() => onAction('false_alarm')} data-testid="alert-false-alarm">
                  <ThumbsDown aria-hidden />
                </IconButton>
                <Button size="xs" variant="secondary" disabled={pending} onClick={() => onAction('ack')} data-testid="alert-ack">
                  <Check aria-hidden />
                  {t('actions.ack')}
                </Button>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}
