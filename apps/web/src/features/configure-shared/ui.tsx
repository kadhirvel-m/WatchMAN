'use client';
/**
 * Building blocks shared by the configure screens (candidates for promotion to components/wm or ds):
 * write-access gating with a reason, page sections, key/value lists, status badges, a sticky save bar,
 * a conflict notice, maintenance banner, tabs bound to the URL and small formatters.
 */
import { useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { parseAsString, useQueryState } from 'nuqs';
import { ArrowLeft, CircleCheck, CircleX, Info, RefreshCw, TriangleAlert } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import type { Permission } from '@/lib/rbac/permissions';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Badge, StatusDot, type BadgeProps, type StatusTone } from '@/components/ds/badge';
import { Banner } from '@/components/ds/banner';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Tooltip } from '@/components/ds/tooltip';
import { LoadingRegion, Skeleton } from '@/components/ds/states';
import { useMaintenance } from './queries';

// ---------------------------------------------------------------------------------------------------
// Online / write access
// ---------------------------------------------------------------------------------------------------
function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
}
/** Current time for render-time comparisons (ticks every `interval` ms; pure for the React compiler). */
export function useNowMs(interval = 60_000) {
  return useNow({ updateInterval: interval }).getTime();
}

export function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
}

export type DenyReason = 'readOnly' | 'offline' | 'permission';

/** Can the user write here? Returns the reason when not (view-as read-only, offline, missing permission). */
export function useWriteAccess(perm: Permission) {
  const { can, readOnly } = useMe();
  const online = useOnline();
  const reason: DenyReason | null = readOnly ? 'readOnly' : !can(perm) ? 'permission' : !online ? 'offline' : null;
  return { allowed: reason === null, reason };
}

/** Wraps a control that needs write access: disabled with an explanatory tooltip when not allowed. */
export function WriteGuard({ reason, children }: { reason: DenyReason | null; children: (disabled: boolean) => ReactNode }) {
  const t = useTranslations('cfgCommon.deny');
  if (!reason) return <>{children(false)}</>;
  return (
    <Tooltip content={t(reason)}>
      <span className="inline-flex" tabIndex={0}>
        {children(true)}
      </span>
    </Tooltip>
  );
}

/** Strip at the top of a writing screen when the user can only view it. */
export function AccessBanner({ reason, className }: { reason: DenyReason | null; className?: string }) {
  const t = useTranslations('cfgCommon.deny');
  if (!reason || reason === 'offline') return null;
  return (
    <Banner kind="readonly" className={cn('mb-4 rounded-lg border', className)}>
      {t(`${reason}Banner`)}
    </Banner>
  );
}

/** Active maintenance window for a site (N06): writes may be queued and alerts are reduced. */
export function MaintenanceBanner({ siteId, className }: { siteId?: string; className?: string }) {
  const t = useTranslations('cfgCommon');
  const { can } = useMe();
  const f = useFormatter();
  const q = useMaintenance(siteId, can('sites:read'));
  const now = useNowMs();
  const active = (q.data ?? []).find((m) => !m.cancelled_at && Date.parse(m.starts_at ?? '') <= now && Date.parse(m.ends_at ?? '') > now && (!siteId || m.site_id === siteId || !m.site_id));
  if (!active) return null;
  return (
    <Banner kind="info" className={cn('mb-4 rounded-lg border', className)} data-testid="maintenance-banner">
      {t('maintenance', { reason: active.reason ?? '', until: f.dateTime(new Date(active.ends_at ?? ''), { hour: '2-digit', minute: '2-digit' }) })}
    </Banner>
  );
}

// ---------------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------------
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="mb-3 inline-flex items-center gap-1.5 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
      <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden />
      {label}
    </Link>
  );
}

export function Section({ title, description, actions, icon, children, className, contentClassName, id, testId }: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  id?: string;
  testId?: string;
}) {
  return (
    <Card className={className} id={id} data-testid={testId}>
      <CardHeader title={title} description={description} actions={actions} icon={icon} />
      <CardContent className={contentClassName}>{children}</CardContent>
    </Card>
  );
}

/** Two-column description list that stacks on phones. */
export function KeyValues({ items, className }: { items: { label: string; value: ReactNode; mono?: boolean }[]; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-1 gap-x-4 gap-y-2.5 text-[13px] sm:grid-cols-[minmax(8rem,auto)_1fr]', className)}>
      {items.map((it) => (
        <div key={it.label} className="contents">
          <dt className="text-muted-foreground">{it.label}</dt>
          <dd className={cn('min-w-0 break-words', it.mono && 'font-mono text-xs')}>{it.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PageSkeleton({ cards = 3 }: { cards?: number }) {
  return (
    <LoadingRegion className="grid min-w-0 gap-4 [&>*]:min-w-0">
      <Skeleton className="h-7 w-full max-w-64" />
      <Skeleton className="h-4 w-full max-w-96" />
      <div className="mt-2 grid gap-4 lg:grid-cols-3">
        {Array.from({ length: cards }, (_, i) => (
          <Skeleton key={i} className="h-40" />
        ))}
      </div>
      <Skeleton className="h-64" />
    </LoadingRegion>
  );
}

/** Sticky bottom bar for forms with unsaved changes. */
export function SaveBar({ dirty, saving, onSave, onReset, disabled, saveLabel }: { dirty: boolean; saving?: boolean; onSave: () => void; onReset: () => void; disabled?: boolean; saveLabel?: string }) {
  const t = useTranslations('cfgCommon');
  if (!dirty) return null;
  return (
    <div role="region" aria-label={t('unsaved')} className="sticky bottom-3 z-20 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-strong bg-surface-2 px-4 py-2.5 shadow-pop">
      <p className="text-[13px] text-muted-foreground">{t('unsaved')}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="ghost" size="sm" onClick={onReset} disabled={saving}>
          {t('discard')}
        </Button>
        <Button size="sm" onClick={onSave} loading={saving} disabled={disabled} data-testid="save-bar-save">
          {saveLabel ?? t('saveChanges')}
        </Button>
      </div>
    </div>
  );
}

const NOTICE = {
  success: { icon: CircleCheck, cls: 'border-success/30 bg-success-bg text-success', role: 'status' },
  danger: { icon: CircleX, cls: 'border-destructive/30 bg-destructive-muted text-destructive', role: 'alert' },
  warning: { icon: TriangleAlert, cls: 'border-warning/30 bg-warning-bg text-warning', role: 'status' },
  info: { icon: Info, cls: 'border-info/30 bg-info-bg text-info', role: 'status' },
} as const;

/** Inline outcome / advisory box (icon + text, never colour alone). */
export function Notice({ tone, children, action, className, testId }: { tone: keyof typeof NOTICE; children: ReactNode; action?: ReactNode; className?: string; testId?: string }) {
  const n = NOTICE[tone];
  const Icon = n.icon;
  return (
    <div role={n.role} className={cn('flex flex-wrap items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-[13px]', n.cls, className)} data-testid={testId} data-tone={tone}>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 text-foreground">{children}</div>
      {action}
    </div>
  );
}

/** 409/412 notice: keeps the user's input and offers to reload the latest version. */
export function ConflictNotice({ onReload, className }: { onReload: () => void; className?: string }) {
  const t = useTranslations('cfgCommon');
  return (
    <div role="alert" className={cn('mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning-bg px-4 py-2.5 text-[13px] text-warning', className)} data-testid="conflict-notice">
      <TriangleAlert className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{t('conflict')}</span>
      <Button size="xs" variant="secondary" onClick={onReload}>
        <RefreshCw aria-hidden />
        {t('reloadLatest')}
      </Button>
    </div>
  );
}

export const isConflict = (e: unknown) => e instanceof ApiError && e.isConflict;
export const isNotImplemented = (e: unknown) => e instanceof ApiError && e.status === 501;
/** Field errors of a 422 problem (`errors: [{field, message}]` or `{field: msg}`), when the gateway sends them. */
export function problemDetail(e: unknown): string | null {
  return e instanceof ApiError && e.status >= 400 && e.status < 500 ? (e.problem.detail ?? null) : null;
}

/** Tabs whose selection lives in the URL (`?tab=`), so a tab can be linked and survives reloads. */
export function useUrlTab<V extends string>(values: readonly V[], fallback: V) {
  const [raw, setRaw] = useQueryState('tab', parseAsString.withDefault(fallback).withOptions({ history: 'replace', clearOnDefault: true }));
  const value = (values as readonly string[]).includes(raw) ? (raw as V) : fallback;
  return [value, (v: string) => void setRaw(v)] as const;
}

// ---------------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------------
type Tone = NonNullable<BadgeProps['tone']>;
const TONES: Record<string, Tone> = {
  online: 'success', ok: 'success', healthy: 'success', active: 'success', good: 'success', succeeded: 'success', passed: 'success', pass: 'success', connected: 'success', sent: 'success', delivered: 'success', read: 'success',
  degraded: 'warning', warning: 'warning', fair: 'warning', partial: 'warning', paused: 'warning', shadow: 'info', onboarding: 'info', syncing: 'info', warn: 'warning', expiring: 'warning', running: 'info', scheduled: 'info', queued: 'info',
  offline: 'danger', error: 'danger', critical: 'danger', poor: 'danger', failed: 'danger', fail: 'danger', auth_failed: 'danger', unreachable: 'danger', tampered: 'danger', revoked: 'neutral', disabled: 'neutral', decommissioned: 'neutral', expired: 'neutral', unknown: 'neutral', cancelled: 'neutral', recorder_offline: 'danger',
};
const DOTS: Record<Tone, StatusTone> = { success: 'online', warning: 'degraded', danger: 'offline', info: 'info', neutral: 'idle', brand: 'brand', gold: 'warning', outline: 'idle' };
export const toneOf = (status: string | null | undefined): Tone => TONES[status ?? ''] ?? 'neutral';

/** Coloured status chip with a dot (never colour alone: the label is always shown). */
export function StatusBadge({ status, label, size = 'md', className }: { status: string | null | undefined; label: string; size?: 'sm' | 'md'; className?: string }) {
  const tone = toneOf(status);
  return (
    <Badge tone={tone} size={size} className={className} data-status={status ?? ''}>
      <StatusDot tone={DOTS[tone]} className="size-1.5" />
      {label}
    </Badge>
  );
}

/** Link styled as a button (Next.js navigation). */
export function LinkButton({ href, children, variant = 'secondary', size = 'sm', className, ...rest }: { href: string; children: ReactNode; variant?: 'primary' | 'secondary' | 'outline' | 'ghost' | 'gold'; size?: 'xs' | 'sm' | 'md'; className?: string; 'data-testid'?: string }) {
  return (
    <Link href={href} className={cn(buttonVariants({ variant, size }), className)} {...rest}>
      {children}
    </Link>
  );
}

// ---------------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------------
export function formatBytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

/** 0..1 → "62%". */
export const pct = (v: number | null | undefined, digits = 0) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(digits)}%`);

/** Seconds → "2 min" / "45 s" / "1 h 30 min" through ICU messages. */
export function useDuration() {
  const t = useTranslations('cfgCommon.dur');
  return (s: number | null | undefined) => {
    if (s === null || s === undefined) return '—';
    if (s < 60) return t('s', { n: Math.round(s) });
    if (s < 3600) return t('min', { n: Math.round(s / 60) });
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    return m ? t('hmin', { h, m }) : t('h', { n: h });
  };
}

/** Day labels 1 = Monday … 7 = Sunday (ISO, as the contract uses). */
export function useDayNames() {
  const t = useTranslations('cfgCommon.days');
  return {
    short: (d: number) => t(`short.${d}` as 'short.1'),
    long: (d: number) => t(`long.${d}` as 'long.1'),
  };
}

export const ISO_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** "21:30" → minutes after midnight. */
export const hhmmToMin = (s: string) => {
  const [h, m] = s.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
export const minToHhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const crossesMidnight = (start: string, end: string) => hhmmToMin(end) <= hhmmToMin(start);

export function copyText(text: string) {
  return navigator.clipboard?.writeText(text);
}

/** Mask a phone number for display (+91 98••• ••210); full number needs PII permission. */
export function maskPhone(e164: string | null | undefined) {
  if (!e164) return '—';
  const d = e164.replace(/[^\d+]/g, '');
  return `${d.slice(0, 3)} ${d.slice(3, 5)}••• ••${d.slice(-3)}`;
}

/** `If-Match` header for optimistic concurrency (empty when the row has no version yet). */
export const ifMatch = (v: number | string | null | undefined): Record<string, string> => (v === null || v === undefined || v === '' ? {} : { 'If-Match': String(v) });
