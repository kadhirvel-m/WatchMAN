'use client';
/**
 * Building blocks shared by the monitor screens. Candidates for promotion to src/components/wm once the
 * orchestrator agrees (listed in the builder report): 501-aware error, write gate, vertical gate,
 * hash chip, key/value list, filter bar, conflict notice.
 */
import { useSyncExternalStore, type ReactNode } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { ArrowLeft, Check, Copy, Hourglass, RefreshCw, Store, Truck, X } from 'lucide-react';
import { api, ApiError } from '@/lib/api/client';
import { localized, cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Banner } from '@/components/ds/banner';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { humanizeRule } from './format';

// ---------------------------------------------------------------------------------------------------------
// navigation
// ---------------------------------------------------------------------------------------------------------
export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="mb-3 inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden /> {label}
    </Link>
  );
}

// ---------------------------------------------------------------------------------------------------------
// states
// ---------------------------------------------------------------------------------------------------------
export const isNotImplemented = (e: unknown) => e instanceof ApiError && e.status === 501;

/** ErrorState that turns a contract-first 501 into a calm "not switched on yet" message (with retry). */
export function MonError({ error, onRetry, compact, className }: { error: unknown; onRetry?: () => void; compact?: boolean; className?: string }) {
  const t = useTranslations('monShared');
  const tc = useTranslations('common');
  if (isNotImplemented(error)) {
    return (
      <EmptyState
        compact={compact}
        className={className}
        icon={<Hourglass />}
        title={t('notReadyTitle')}
        description={t('notReadyHint')}
        action={
          onRetry ? (
            <Button variant="secondary" size="sm" onClick={onRetry}>
              <RefreshCw aria-hidden />
              {tc('retry')}
            </Button>
          ) : undefined
        }
      />
    );
  }
  return <ErrorState error={error} onRetry={onRetry} compact={compact} className={className} />;
}

export function ListSkeleton({ rows = 6, header = true }: { rows?: number; header?: boolean }) {
  return (
    <LoadingRegion className="grid gap-3">
      {header ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[104px] rounded-xl" />
          ))}
        </div>
      ) : null}
      <Skeleton className="h-12 rounded-xl" />
      <div className="grid gap-2">
        {Array.from({ length: rows }, (_, i) => (
          <Skeleton key={i} className="h-12" />
        ))}
      </div>
    </LoadingRegion>
  );
}

export function DetailSkeleton() {
  return (
    <LoadingRegion className="grid gap-4">
      <Skeleton className="h-4 w-24" />
      <Skeleton className="h-8 w-2/3 max-w-lg" />
      <Skeleton className="h-5 w-72 max-w-full" />
      <div className="mt-2 grid gap-4 xl:grid-cols-12">
        <div className="grid gap-4 xl:col-span-8">
          <Skeleton className="aspect-video h-auto w-full rounded-xl" />
          <Skeleton className="h-32 rounded-xl" />
        </div>
        <div className="grid content-start gap-4 xl:col-span-4">
          <Skeleton className="h-48 rounded-xl" />
          <Skeleton className="h-64 rounded-xl" />
        </div>
      </div>
    </LoadingRegion>
  );
}

// ---------------------------------------------------------------------------------------------------------
// layout
// ---------------------------------------------------------------------------------------------------------
export function Section({ title, description, icon, actions, children, className, contentClassName, ...rest }: { title: ReactNode; description?: ReactNode; icon?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; contentClassName?: string; 'data-testid'?: string }) {
  return (
    <Card className={className} {...rest}>
      <CardHeader title={title} description={description} icon={icon} actions={actions} />
      <CardContent className={cn('pt-2', contentClassName)}>{children}</CardContent>
    </Card>
  );
}

export interface KvItem {
  label: string;
  value: ReactNode;
  mono?: boolean;
  hidden?: boolean;
}
export function KeyValues({ items, className }: { items: KvItem[]; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs', className)}>
      {items
        .filter((i) => !i.hidden)
        .map((i) => (
          <div key={i.label} className="contents">
            <dt className="text-faint">{i.label}</dt>
            <dd className={cn('min-w-0 break-words', i.mono ? 'break-all font-mono text-[11px]' : 'text-[13px]')}>{i.value ?? '—'}</dd>
          </div>
        ))}
    </dl>
  );
}

/** Filter strip above a list: wraps on narrow screens, never scrolls the page sideways. */
export function FilterBar({ children, className, label }: { children: ReactNode; className?: string; label: string }) {
  return (
    <Card role="group" aria-label={label} className={cn('mb-3 flex flex-wrap items-end gap-2 p-2', className)}>
      {children}
    </Card>
  );
}

export function FilterField({ label, htmlFor, children, className }: { label: string; htmlFor: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn('grid min-w-0 gap-1', className)}>
      <label htmlFor={htmlFor} className="text-2xs font-medium uppercase tracking-wide text-faint">
        {label}
      </label>
      {children}
    </div>
  );
}

export function StatGrid({ children, label, className }: { children: ReactNode; label: string; className?: string }) {
  return (
    <section aria-label={label} className={cn('mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4', className)}>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------------------------------------
// integrity
// ---------------------------------------------------------------------------------------------------------
export function HashChip({ value, label, className }: { value: string | null | undefined; label?: string; className?: string }) {
  const t = useTranslations('monShared');
  if (!value) return <span className="text-faint">—</span>;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  };
  return (
    <span className={cn('inline-flex min-w-0 max-w-full items-center gap-1', className)}>
      <code className="min-w-0 truncate rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[11px]" title={value}>
        {value}
      </code>
      <IconButton label={label ?? t('copyHash')} size="xs" tooltip={false} onClick={() => void copy()}>
        <Copy aria-hidden />
      </IconButton>
    </span>
  );
}

export function ConflictNotice({ onReload, onDismiss, message }: { onReload: () => void; onDismiss?: () => void; message?: string }) {
  const t = useTranslations('monShared');
  const tc = useTranslations('common');
  return (
    <div role="alert" data-testid="conflict-notice" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-[13px] text-warning">
      <RefreshCw className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{message ?? t('conflict')}</span>
      <Button size="xs" variant="secondary" onClick={onReload}>
        {t('reloadReapply')}
      </Button>
      {onDismiss ? (
        <IconButton label={tc('close')} size="xs" tooltip={false} className="text-warning hover:bg-warning/10 hover:text-warning" onClick={onDismiss}>
          <X aria-hidden />
        </IconButton>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------------------
// write gating: view-as, offline, tenant read-only (non-payment) — U5, U11, U14
// ---------------------------------------------------------------------------------------------------------
const tenantReadOnly = {
  value: false,
  listeners: new Set<() => void>(),
  set(v: boolean) {
    this.value = v;
    this.listeners.forEach((l) => l());
  },
};
/** Called from mutation error handlers: a 403 telling us the tenant is read-only flips the page banner on. */
export function noteWriteError(err: unknown) {
  if (err instanceof ApiError && err.status === 403 && /read_only|suspended|tenant_read_only|non_payment/i.test(`${err.problem.title} ${err.problem.code ?? ''}`) && err.problem.title !== 'read_only_impersonation') tenantReadOnly.set(true);
}
const subscribeOnline = (cb: () => void) => {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
};

/** Can the user write right now? Returns the reason when not (for disabled-button tooltips and banners). */
export function useWriteGate(perm?: Parameters<ReturnType<typeof useMe>['can']>[0]) {
  const { can, readOnly } = useMe();
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const tenantRo = useSyncExternalStore(
    (cb) => {
      tenantReadOnly.listeners.add(cb);
      return () => tenantReadOnly.listeners.delete(cb);
    },
    () => tenantReadOnly.value,
    () => false,
  );
  const reason: 'viewAs' | 'offline' | 'tenantReadOnly' | 'forbidden' | null = readOnly ? 'viewAs' : tenantRo ? 'tenantReadOnly' : !online ? 'offline' : perm && !can(perm) ? 'forbidden' : null;
  return { allowed: reason === null, reason, tenantReadOnly: tenantRo, online };
}

/** In-page banner for a write-heavy screen when the tenant is read-only (non-payment). The shell shows view-as/offline. */
export function WriteGateBanner() {
  const t = useTranslations('monShared');
  const { tenantReadOnly: ro } = useWriteGate();
  if (!ro) return null;
  return (
    <Banner kind="readonly" className="-mx-4 -mt-4 mb-4 sm:-mx-6" data-testid="tenant-readonly-banner">
      {t('tenantReadOnly')}
    </Banner>
  );
}

export function gateHint(t: (k: string) => string, reason: ReturnType<typeof useWriteGate>['reason']): string | undefined {
  return reason ? t(`gate.${reason}`) : undefined;
}

// ---------------------------------------------------------------------------------------------------------
// vertical (jewellery vs logistics)
// ---------------------------------------------------------------------------------------------------------
export function useVertical(): 'jewellery' | 'logistics' {
  const { activeTenant } = useMe();
  return activeTenant?.vertical === 'logistics' ? 'logistics' : 'jewellery';
}

/** Screens that only make sense for one vertical explain themselves to the other one instead of 404-ing. */
export function VerticalGate({ vertical, children }: { vertical: 'jewellery' | 'logistics'; children: ReactNode }) {
  const t = useTranslations('monShared');
  const current = useVertical();
  if (current === vertical) return <>{children}</>;
  return (
    <Card data-testid="vertical-gate">
      <EmptyState icon={vertical === 'logistics' ? <Truck /> : <Store />} title={t(`verticalOnly.${vertical}`)} description={t(`verticalOnlyHint.${vertical}`)} />
    </Card>
  );
}

// ---------------------------------------------------------------------------------------------------------
// names
// ---------------------------------------------------------------------------------------------------------
/** rule id → localised rule name (from GET /rule-definitions, cached for the session). */
export function useRuleNames() {
  const locale = useLocale();
  const defs = useQuery({ queryKey: ['rule-definitions'], queryFn: () => api.ruleDefinitions(), staleTime: 600_000, select: (p) => new Map(p.items.map((r) => [r.id ?? '', r.name])) });
  return (ruleId: string | null | undefined) => localized(defs.data?.get(ruleId ?? ''), locale) || humanizeRule(ruleId);
}

/** user id → display name (GET /members when allowed). */
export function useMemberNames() {
  const { can } = useMe();
  const t = useTranslations('monShared');
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, enabled: can('users:read'), staleTime: 300_000, select: (p) => new Map(p.items.map((m) => [m.user_id, m.full_name ?? ''])) });
  return (userId: string | null | undefined) => (userId ? members.data?.get(userId) || t('someone') : t('system'));
}

// ---------------------------------------------------------------------------------------------------------
// small badges
// ---------------------------------------------------------------------------------------------------------
type Tone = 'neutral' | 'brand' | 'gold' | 'success' | 'warning' | 'danger' | 'info' | 'outline';
/** Status chip with a tone map; the label comes from the caller (already translated). */
export function StatusChip({ tone, children, size = 'sm', icon }: { tone: Tone; children: ReactNode; size?: 'sm' | 'md'; icon?: ReactNode }) {
  return (
    <Badge tone={tone} size={size}>
      {icon}
      {children}
    </Badge>
  );
}

export function YesNo({ value }: { value: boolean | null | undefined }) {
  const t = useTranslations('monShared');
  return value ? (
    <span className="inline-flex items-center gap-1 text-success">
      <Check className="size-3.5" aria-hidden />
      {t('yes')}
    </span>
  ) : (
    <span className="text-muted-foreground">{t('no')}</span>
  );
}
