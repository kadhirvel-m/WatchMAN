'use client';
/**
 * Building blocks shared by the super-admin screens. Candidates for promotion to src/components/wm (see the
 * area report): NativeSelect, ReasonDialog, KeyValues, LiveStamp, Countdown, PanelCard, TenantStatusBadge.
 */
import { forwardRef, useEffect, useId, useState, type ReactNode, type SelectHTMLAttributes } from 'react';
import { AlertDialog as AD } from 'radix-ui';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { ChevronDown, RefreshCw, TriangleAlert } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card, CardHeader } from '@/components/ds/card';
import { Input, Label, Textarea } from '@/components/ds/input';
import { ErrorState, Skeleton, LoadingRegion, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';

// ---------------------------------------------------------------------------------------------------------------
// Native select (keyboard + mobile friendly; keeps `selectOption` working in tests)
// ---------------------------------------------------------------------------------------------------------------
export const NativeSelect = forwardRef<HTMLSelectElement, Omit<SelectHTMLAttributes<HTMLSelectElement>, 'size'> & { size?: 'sm' | 'md' }>(function NativeSelect({ className, size = 'md', children, ...props }, ref) {
  return (
    <span className={cn('relative inline-flex min-w-0', className)}>
      <select
        ref={ref}
        className={cn(
          'w-full min-w-0 appearance-none rounded-md border border-input bg-inset pe-8 ps-2.5 text-[13px] text-foreground outline-none transition-[border-color,box-shadow] hover:border-border-strong focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive pointer-coarse:min-h-10',
          size === 'sm' ? 'h-8' : 'h-9',
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute end-2.5 top-1/2 size-3.5 -translate-y-1/2 text-faint" />
    </span>
  );
});

// ---------------------------------------------------------------------------------------------------------------
// Reason / typed-confirmation dialog (audited actions)
// ---------------------------------------------------------------------------------------------------------------
export interface ReasonValues {
  reason: string;
  durationMin: number | null;
}

/**
 * High-impact confirmation: optional reason (min length, audited), optional expiry choice and optional typed phrase.
 * Errors from `onConfirm` stay inside the dialog (the input is kept) so the user can retry.
 */
export function ReasonDialog({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  confirmLabel,
  tone = 'danger',
  requireReason = true,
  reasonMin = 5,
  reasonLabel,
  reasonHint,
  confirmPhrase,
  durations,
  durationLabel,
  formatDuration,
  onConfirm,
  children,
  testId,
}: {
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  trigger?: ReactNode;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  tone?: 'danger' | 'default';
  requireReason?: boolean;
  reasonMin?: number;
  reasonLabel?: string;
  reasonHint?: string;
  confirmPhrase?: string;
  durations?: number[];
  durationLabel?: string;
  formatDuration?: (m: number) => string;
  onConfirm: (v: ReasonValues) => Promise<unknown> | unknown;
  children?: ReactNode;
  testId?: string;
}) {
  const t = useTranslations('adminKit');
  const tc = useTranslations('common');
  const errMsg = useErrorMessage();
  const uid = useId();
  const [inner, setInner] = useState(false);
  const isOpen = open ?? inner;
  const [reason, setReason] = useState('');
  const [phrase, setPhrase] = useState('');
  const [duration, setDuration] = useState<number | null>(durations?.[0] ?? null);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setOpen = (v: boolean) => {
    if (!v) {
      setReason('');
      setPhrase('');
      setTouched(false);
      setError(null);
      setDuration(durations?.[0] ?? null);
    }
    (onOpenChange ?? setInner)(v);
  };
  const reasonOk = !requireReason || reason.trim().length >= reasonMin;
  const phraseOk = !confirmPhrase || phrase.trim().toUpperCase() === confirmPhrase.toUpperCase();
  const submit = async () => {
    setTouched(true);
    if (!reasonOk || !phraseOk) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm({ reason: reason.trim(), durationMin: duration });
      setOpen(false);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <AD.Root open={isOpen} onOpenChange={setOpen}>
      {trigger ? <AD.Trigger asChild>{trigger}</AD.Trigger> : null}
      <AD.Portal>
        <AD.Overlay className="fixed inset-0 z-[60] animate-fade bg-overlay backdrop-blur-[2px]" />
        <AD.Content
          data-testid={testId}
          className="fixed start-1/2 top-1/2 z-[61] grid max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 animate-pop gap-4 overflow-y-auto rounded-xl border border-border-strong bg-surface p-5 shadow-pop outline-none rtl:translate-x-1/2"
        >
          <div className="flex gap-3">
            {tone === 'danger' ? (
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-destructive-muted text-destructive">
                <TriangleAlert className="size-4" />
              </span>
            ) : null}
            <div className="grid min-w-0 gap-1">
              <AD.Title className="text-base font-semibold tracking-tight">{title}</AD.Title>
              <AD.Description asChild>
                <div className="text-[13px] text-muted-foreground">{description ?? t('confirmDefault')}</div>
              </AD.Description>
            </div>
          </div>
          {children}
          {requireReason ? (
            <div className="grid gap-1.5">
              <Label htmlFor={`${uid}-reason`}>{reasonLabel ?? t('reason')}</Label>
              <Textarea
                id={`${uid}-reason`}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                rows={3}
                aria-invalid={touched && !reasonOk ? true : undefined}
                aria-describedby={`${uid}-reason-d`}
                autoFocus
              />
              <p id={`${uid}-reason-d`} role={touched && !reasonOk ? 'alert' : undefined} className={cn('text-xs', touched && !reasonOk ? 'text-destructive' : 'text-faint')}>
                {touched && !reasonOk ? t('reasonTooShort', { n: reasonMin }) : (reasonHint ?? t('reasonAudited'))}
              </p>
            </div>
          ) : null}
          {durations?.length ? (
            <div className="grid gap-1.5">
              <Label htmlFor={`${uid}-dur`}>{durationLabel ?? t('expiresAfter')}</Label>
              <NativeSelect id={`${uid}-dur`} value={duration ?? ''} onChange={(e) => setDuration(Number(e.target.value))}>
                {durations.map((d) => (
                  <option key={d} value={d}>
                    {formatDuration ? formatDuration(d) : t('minutes', { n: d })}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          {confirmPhrase ? (
            <div className="grid gap-1.5">
              <Label htmlFor={`${uid}-phrase`}>{t.rich('typeToConfirm', { phrase: confirmPhrase, b: (c) => <b className="font-mono text-foreground">{c}</b> })}</Label>
              <Input id={`${uid}-phrase`} value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" spellCheck={false} aria-invalid={touched && !phraseOk ? true : undefined} />
              {touched && !phraseOk ? <p role="alert" className="text-xs text-destructive">{t('phraseMismatch')}</p> : null}
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive-muted px-3 py-2 text-xs text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <AD.Cancel asChild>
              <Button variant="secondary">{tc('cancel')}</Button>
            </AD.Cancel>
            <Button variant={tone === 'danger' ? 'destructive' : 'primary'} loading={busy} disabled={Boolean(confirmPhrase) && !phraseOk} onClick={() => void submit()} data-testid={testId ? `${testId}-confirm` : undefined}>
              {confirmLabel}
            </Button>
          </div>
        </AD.Content>
      </AD.Portal>
    </AD.Root>
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Layout helpers
// ---------------------------------------------------------------------------------------------------------------
/** Definition list in a responsive two-column grid. */
export function KeyValues({ items, className, cols = 2 }: { items: { label: string; value: ReactNode; mono?: boolean }[]; className?: string; cols?: 1 | 2 | 3 }) {
  return (
    <dl className={cn('grid gap-x-6 gap-y-3', cols === 1 ? 'grid-cols-1' : cols === 3 ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3' : 'grid-cols-1 sm:grid-cols-2', className)}>
      {items.map((it) => (
        <div key={it.label} className="grid min-w-0 gap-0.5">
          <dt className="text-xs text-faint">{it.label}</dt>
          <dd className={cn('min-w-0 break-words text-[13px] text-foreground', it.mono && 'font-mono text-xs')}>{it.value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Card whose body degrades on its own (U3): skeleton while loading, compact error + retry when it fails. */
export function PanelCard({
  title,
  description,
  icon,
  actions,
  query,
  skeletonRows = 3,
  children,
  className,
  bodyClassName,
  testId,
}: {
  title: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  query?: { isPending: boolean; error: unknown; refetch: () => unknown; data?: unknown };
  skeletonRows?: number;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  testId?: string;
}) {
  const failed = query && query.data === undefined && !query.isPending;
  const loading = query && query.data === undefined && query.isPending;
  return (
    <Card className={cn('flex flex-col', className)} data-testid={testId}>
      <CardHeader title={title} description={description} icon={icon} actions={actions} />
      <div className={cn('flex-1 p-4', bodyClassName)}>
        {loading ? (
          <LoadingRegion className="grid gap-2">
            {Array.from({ length: skeletonRows }, (_, i) => (
              <Skeleton key={i} className="h-9 w-full" />
            ))}
          </LoadingRegion>
        ) : failed ? (
          <ErrorState compact error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          children
        )}
      </div>
    </Card>
  );
}

/** "Updated 2 min ago" + refresh (U6). */
export function LiveStamp({ at, onRefresh, refreshing }: { at: string | number | null | undefined; onRefresh?: () => void; refreshing?: boolean }) {
  const t = useTranslations('adminKit');
  const now = useNow({ updateInterval: 15_000 }).getTime();
  // Server clocks run slightly ahead sometimes; never say "in 1 second" for a past refresh.
  const ms = at === null || at === undefined ? null : Math.min(typeof at === 'number' ? at : Date.parse(at), now);
  const value = ms === null || Number.isNaN(ms) ? null : new Date(ms).toISOString();
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-faint">
      <span>
        {t('updated')} <Time value={value} mode="relative" />
      </span>
      {onRefresh ? (
        <IconButton label={t('refresh')} size="xs" variant="ghost" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw aria-hidden className={cn(refreshing && 'animate-spin')} />
        </IconButton>
      ) : null}
    </span>
  );
}

/** Counts down to `to`; turns red when overdue. */
export function Countdown({ to, className, overdueLabel }: { to: string | null | undefined; className?: string; overdueLabel?: string }) {
  const t = useTranslations('adminKit');
  const now = useNow({ updateInterval: 30_000 }).getTime();
  if (!to) return <span className={className}>—</span>;
  const ms = new Date(to).getTime() - now;
  const abs = Math.abs(ms);
  const d = Math.floor(abs / 86_400_000);
  const h = Math.floor((abs % 86_400_000) / 3_600_000);
  const m = Math.max(0, Math.floor((abs % 3_600_000) / 60_000));
  const text = d > 0 ? t('dh', { d, h }) : h > 0 ? t('hm', { h, m }) : t('m', { m });
  return (
    <time dateTime={to} title={new Date(to).toISOString()} className={cn('tabular', ms < 0 ? 'font-medium text-destructive' : ms < 3_600_000 ? 'text-warning' : '', className)}>
      {ms < 0 ? (overdueLabel ? `${overdueLabel} · ${text}` : t('overdueBy', { t: text })) : t('inTime', { t: text })}
    </time>
  );
}

export const TENANT_STATUS_TONE: Record<string, 'success' | 'info' | 'warning' | 'danger' | 'neutral' | 'gold'> = {
  active: 'success', shadow: 'info', grace: 'warning', read_only: 'warning', paused: 'danger', cancelled: 'neutral',
};

export function TenantStatusBadge({ status }: { status: string | null | undefined }) {
  const t = useTranslations('adminKit.tenantStatus');
  const s = status ?? 'active';
  return <Badge tone={TENANT_STATUS_TONE[s] ?? 'neutral'}>{t.has(s) ? t(s) : s}</Badge>;
}

/** Shows a 412/409 "changed by someone else" notice with reload; the form keeps the user's input. */
export function ConflictNotice({ onReload, className }: { onReload: () => void; className?: string }) {
  const t = useTranslations('adminKit');
  return (
    <div role="alert" className={cn('flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning', className)}>
      <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{t('conflict')}</span>
      <Button size="xs" variant="secondary" onClick={onReload}>
        {t('reloadKeep')}
      </Button>
    </div>
  );
}

/** Small horizontal meter with a value label; colour follows thresholds. */
export function Meter({ value, max = 100, label, warnAt = 80, dangerAt = 90, suffix = '%', hideValue }: { value: number | null | undefined; max?: number; label: string; warnAt?: number; dangerAt?: number; suffix?: string; hideValue?: boolean }) {
  const f = useFormatter();
  if (value === null || value === undefined) return <span className="text-xs text-faint">—</span>;
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const tone = pct >= dangerAt ? 'bg-destructive' : pct >= warnAt ? 'bg-warning' : 'bg-success';
  return (
    <span className="flex min-w-24 items-center gap-2">
      <span role="meter" aria-label={label} aria-valuenow={Math.round(value)} aria-valuemin={0} aria-valuemax={max} className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
        <span className={cn('absolute inset-y-0 start-0 rounded-full', tone)} style={{ width: `${pct}%` }} />
      </span>
      {hideValue ? null : (
        <span className="tabular w-12 text-end text-xs text-muted-foreground">
          {f.number(value, { maximumFractionDigits: 1 })}
          {suffix}
        </span>
      )}
    </span>
  );
}

/** Copies text on click (ids, IRNs, hashes). */
export function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(null), 1500);
    return () => clearTimeout(id);
  }, [copied]);
  return {
    copied,
    copy: (v: string) => {
      void navigator.clipboard?.writeText(v).catch(() => undefined);
      setCopied(v);
    },
  };
}

/** Filter bar wrapper that stacks at 360 px. */
export function FilterBar({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div role="search" aria-label={label} className="mb-4 flex flex-wrap items-end gap-3">
      {children}
    </div>
  );
}

export function LabeledControl({ label, children, className, htmlFor }: { label: string; children: ReactNode; className?: string; htmlFor: string }) {
  return (
    <div className={cn('grid min-w-0 gap-1', className)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
    </div>
  );
}

/** navigator.onLine with live updates (writes are disabled while offline). */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    sync();
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
    };
  }, []);
  return online;
}

/** Inline offline / read-only notice shown above a form or toolbar. */
export function WriteGuard({ canWrite, className }: { canWrite: boolean; className?: string }) {
  const t = useTranslations('adminKit');
  const online = useOnline();
  if (online && canWrite) return null;
  return (
    <p role="status" className={cn('flex items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground', className)}>
      <TriangleAlert className="size-3.5 shrink-0" aria-hidden />
      {!online ? t('offline') : t('readOnlyRole')}
    </p>
  );
}

/** Explains an operation the API contract does not offer yet (degrades instead of mocking outside the spec). */
export function NotInApi({ className, children }: { className?: string; children?: ReactNode }) {
  const t = useTranslations('adminKit');
  return (
    <div className={cn('rounded-lg border border-dashed border-border-strong bg-surface-2/50 px-3 py-2.5 text-xs text-muted-foreground', className)} data-testid="not-in-api">
      <p className="font-medium text-foreground">{t('notInApi')}</p>
      <p className="mt-0.5">{children ?? t('notInApiHint')}</p>
    </div>
  );
}
