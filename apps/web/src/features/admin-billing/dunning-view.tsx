'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { CalendarClock, Eye, Lock, PauseCircle, RefreshCw, Send } from 'lucide-react';
import { api, post } from '@/lib/api/client';
import type { Invoice, Tenant } from '@/lib/api/types';
import { formatPaise, cn } from '@/lib/utils';
import { Button } from '@/components/ds/button';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { Countdown, ReasonDialog, TenantStatusBadge, useOnline } from '@/features/admin-shared/components';
import { useAllInvoices, useAllTenants } from '@/features/admin-shared/queries';
import { InvoiceStatusBadge } from './invoices-view';
import { RecordPaymentButton, outstandingOf } from './record-payment';

/** P11 dunning ladder: overdue → grace (7 days) → read-only → paused. Data is never deleted. */
export const LADDER = ['overdue', 'grace', 'read_only', 'paused'] as const;
export type Rung = (typeof LADDER)[number];

export interface DunningCase {
  tenant: Tenant;
  rung: Rung;
  invoices: Invoice[];
  owed: number;
  since: string | null;
  next: string | null;
}

export function dunningCases(tenants: Tenant[], invoices: Invoice[]): DunningCase[] {
  const open = invoices.filter((i) => i.status === 'overdue' || i.status === 'partially_paid' || i.status === 'issued');
  const out: DunningCase[] = [];
  for (const t of tenants) {
    const mine = open.filter((i) => i.tenant_id === t.id);
    const overdue = mine.filter((i) => i.status === 'overdue' || (i.due_date && Date.parse(i.due_date) < Date.now()));
    let rung: Rung | null = null;
    if (t.status === 'paused') rung = 'paused';
    else if (t.status === 'read_only') rung = 'read_only';
    else if (t.status === 'grace') rung = 'grace';
    else if (overdue.length) rung = 'overdue';
    if (!rung) continue;
    out.push({
      tenant: t,
      rung,
      invoices: mine,
      owed: mine.reduce((s, i) => s + outstandingOf(i), 0),
      since: rung === 'paused' ? (t.paused_since ?? null) : rung === 'read_only' ? (t.read_only_since ?? null) : rung === 'grace' ? (t.status_changed_at ?? null) : (overdue[0]?.due_date ?? null),
      next: rung === 'grace' ? (t.grace_until ?? null) : null,
    });
  }
  return out.sort((a, b) => LADDER.indexOf(b.rung) - LADDER.indexOf(a.rung) || b.owed - a.owed);
}

const ICON = { overdue: CalendarClock, grace: CalendarClock, read_only: Lock, paused: PauseCircle } as const;

export function DunningView() {
  const t = useTranslations('dunning');
  const f = useFormatter();
  const locale = useLocale();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const online = useOnline();
  const { can } = useMe();
  const tenants = useAllTenants();
  const invoices = useAllInvoices();
  const cases = useMemo(() => dunningCases(tenants.data ?? [], invoices.data ?? []), [tenants.data, invoices.data]);
  const sweep = useMutation({
    mutationFn: () => api.admin.runBillingSweep(),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['tenants'] });
      void qc.invalidateQueries({ queryKey: ['invoices'] });
      toast.success(t('sweepDone'));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const remind = useMutation({
    mutationFn: (ids: string[]) => Promise.all(ids.map((id) => post('/invoices/{id}/payment-link', { params: { id } }))),
    onSuccess: (_r, ids) => toast.success(t('reminded', { n: ids.length })),
    onError: (e) => toast.error(errMsg(e)),
  });
  const canBill = can('admin:billing');
  const loading = tenants.isPending || invoices.isPending;
  const failed = !loading && (!tenants.data || !invoices.data);
  return (
    <div data-testid="dunning">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        actions={
          canBill ? (
            <ReasonDialog
              title={t('sweepTitle')}
              description={t('sweepBody')}
              confirmLabel={t('sweep')}
              tone="default"
              trigger={
                <Button size="sm" variant="secondary" disabled={!online}>
                  <RefreshCw aria-hidden />
                  {t('sweep')}
                </Button>
              }
              onConfirm={() => sweep.mutateAsync()}
            />
          ) : null
        }
      />
      <section aria-label={t('ladder')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        {LADDER.map((r) => {
          const xs = cases.filter((c) => c.rung === r);
          const Icon = ICON[r];
          return <Stat key={r} label={t(`rungs.${r}`)} icon={<Icon />} loading={loading} value={f.number(xs.length)} emphasis={r === 'paused' && xs.length ? 'danger' : r !== 'overdue' && xs.length ? 'warning' : undefined} hint={formatPaise(xs.reduce((s, c) => s + c.owed, 0), locale)} />;
        })}
      </section>
      <p className="mb-4 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted-foreground">{t('policy')}</p>
      {loading ? (
        <LoadingRegion className="grid gap-3">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
        </LoadingRegion>
      ) : failed ? (
        <ErrorState
          error={tenants.error ?? invoices.error}
          onRetry={() => {
            void tenants.refetch();
            void invoices.refetch();
          }}
        />
      ) : cases.length === 0 ? (
        <EmptyState title={t('empty')} description={t('emptyHint')} />
      ) : (
        <ol className="grid gap-3" aria-label={t('cases')}>
          {cases.map((c) => {
            const step = LADDER.indexOf(c.rung);
            return (
              <li key={c.tenant.id} className="rounded-xl border border-border bg-surface p-4 shadow-card" data-testid="dunning-case">
                <div className="flex flex-wrap items-center gap-2">
                  <Link href={`/admin/tenants/${c.tenant.id}?tab=billing`} className="text-[15px] font-semibold hover:underline">
                    {c.tenant.name}
                  </Link>
                  <TenantStatusBadge status={c.tenant.status} />
                  <span className="tabular ms-auto text-[15px] font-semibold">{formatPaise(c.owed, locale)}</span>
                </div>
                <ol className="mt-3 grid grid-cols-4 gap-1" aria-label={t('progress', { name: c.tenant.name ?? '' })}>
                  {LADDER.map((r, i) => (
                    <li key={r} className="grid gap-1">
                      <span className={cn('h-1.5 rounded-full', i < step ? 'bg-warning/60' : i === step ? (r === 'paused' ? 'bg-destructive' : 'bg-warning') : 'bg-surface-3')} />
                      <span className={cn('truncate text-[11px]', i === step ? 'font-medium text-foreground' : 'text-faint')} aria-current={i === step ? 'step' : undefined}>
                        {t(`rungs.${r}`)}
                      </span>
                    </li>
                  ))}
                </ol>
                <p className="mt-2 text-xs text-muted-foreground">
                  {c.since ? (
                    <>
                      {t('since')} <Time value={c.since} mode="relative" />
                    </>
                  ) : null}
                  {c.next ? (
                    <>
                      {c.since ? ' · ' : ''}
                      {t('readOnlyIn')} <Countdown to={c.next} />
                    </>
                  ) : null}
                  {c.tenant.status_override ? `${c.since || c.next ? ' · ' : ''}${t('manualOverride')}` : ''}
                </p>
                {c.invoices.length ? (
                  <ul className="mt-3 grid gap-1.5">
                    {c.invoices.map((i) => (
                      <li key={i.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-xs">
                        <Link href={`/admin/invoices/${i.id}`} className="font-mono font-medium hover:underline">
                          {i.number}
                        </Link>
                        <InvoiceStatusBadge status={i.status} />
                        <span className="text-faint">
                          {t('due')} <Time value={i.due_date ?? null} mode="date" />
                        </span>
                        <span className="tabular ms-auto">{formatPaise(outstandingOf(i), locale)}</span>
                        {canBill ? <RecordPaymentButton invoice={i} customer={c.tenant.name ?? ''} /> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  {canBill && c.invoices.length ? (
                    <Button size="xs" variant="secondary" disabled={!online} loading={remind.isPending && remind.variables?.[0] === c.invoices[0]?.id} onClick={() => remind.mutate(c.invoices.map((i) => i.id ?? ''))}>
                      <Send aria-hidden />
                      {t('sendLink')}
                    </Button>
                  ) : null}
                  {can('admin:impersonate') ? (
                    <Link href={`/admin/view-as?tenant=${c.tenant.id}`} className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground hover:bg-surface-2 hover:text-foreground">
                      <Eye className="size-3.5" aria-hidden />
                      {t('viewAs')}
                    </Link>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
