'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { AlertTriangle, Banknote, ChevronDown, Landmark, Receipt } from 'lucide-react';
import { asRecord, asString } from '@/lib/api/json';
import { Badge } from '@/components/ds/badge';
import { buttonVariants } from '@/components/ds/button';
import { Card, CardHeader } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { Time } from '@/components/common/time';
import { downloadCsv } from '@/lib/csv';
import { cn, formatPaise } from '@/lib/utils';
import { commissionStatus, financialYear, payoutsOf, tdsOf } from '@/features/dealer-shared/model';
import { useCommissions, useCustomers, useDealer } from '@/features/dealer-shared/queries';

export function DealerPayouts() {
  const t = useTranslations('payouts');
  const f = useFormatter();
  const locale = useLocale();
  const q = useCommissions();
  const dealer = useDealer();
  const customers = useCustomers();
  const [open, setOpen] = useState<string | null>(null);
  const money = (p: number) => formatPaise(p, locale);
  const payouts = payoutsOf(q.data ?? []);
  const upcoming = (q.data ?? []).filter((c) => commissionStatus(c) === 'approved').reduce((s, c) => s + (c.amount_paise ?? 0), 0);
  const bank = asRecord(asRecord(dealer.data?.metadata).bank);
  const hasBank = Boolean(asString(bank.account_last4) && asString(bank.ifsc));
  const fy = payouts[0] ? financialYear(payouts[0].paidAt) : null;
  const fyRows = payouts.filter((p) => fy && financialYear(p.paidAt) === fy);
  const name = (id: string | null | undefined) => customers.data?.find((c) => c.id === id)?.name ?? '—';

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      {!dealer.isPending && !hasBank ? (
        <p role="alert" data-testid="bank-missing" className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-[13px] text-warning">
          <AlertTriangle className="size-4" aria-hidden /> <span className="flex-1">{t('bankMissing')}</span>
          <Link href="/dealer/profile" className={buttonVariants({ size: 'xs', variant: 'secondary' })}>{t('addBank')}</Link>
        </p>
      ) : null}
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat className="overflow-hidden" label={t('next')} value={money(upcoming - tdsOf(upcoming))} icon={<Banknote />} loading={q.isPending} hint={t('nextHint', { gross: money(upcoming) })} />
        <Stat className="overflow-hidden" label={t('fyNet', { fy: fy ?? '—' })} value={money(fyRows.reduce((s, p) => s + p.net, 0))} icon={<Landmark />} loading={q.isPending} />
        <Stat className="overflow-hidden" label={t('fyTds', { fy: fy ?? '—' })} value={money(fyRows.reduce((s, p) => s + p.tds, 0))} icon={<Receipt />} loading={q.isPending} hint={t('tdsHint')} />
        <Stat className="overflow-hidden" label={t('account')} value={hasBank ? `••••${asString(bank.account_last4)}` : '—'} icon={<Landmark />} loading={dealer.isPending} hint={hasBank ? `${asString(bank.bank_name)} · ${asString(bank.ifsc)}` : t('noAccount')} />
      </section>
      <Card>
        <CardHeader title={t('history')} description={t('historyHint')} actions={payouts.length ? (
          <button type="button" className={buttonVariants({ size: 'xs', variant: 'secondary' })} onClick={() => downloadCsv('payouts.csv', [[t('ref'), t('date'), t('gross'), t('tds'), t('net')], ...payouts.map((p) => [p.ref, p.paidAt, p.gross / 100, p.tds / 100, p.net / 100])])}>{t('csv')}</button>
        ) : undefined} />
        {q.isPending ? (
          <LoadingRegion className="grid gap-2 p-4">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-12" />)}</LoadingRegion>
        ) : q.error && !q.data ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : payouts.length === 0 ? (
          <EmptyState icon={<Banknote />} title={t('empty')} description={t('emptyHint')} />
        ) : (
          <ul className="divide-y divide-border-subtle" data-testid="payouts">
            {payouts.map((p) => {
              const isOpen = open === p.ref;
              return (
                <li key={p.ref}>
                  <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : p.ref)} className="grid w-full grid-cols-[1fr_auto] items-center gap-3 px-4 py-3 text-start outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring sm:grid-cols-[1.2fr_1fr_1fr_1fr_auto]">
                    <span className="grid min-w-0"><span className="truncate font-mono text-xs">{p.ref}</span><span className="text-xs text-faint"><Time value={p.paidAt} mode="date" /></span></span>
                    <span className="tabular hidden text-[13px] text-muted-foreground sm:block">{money(p.gross)}</span>
                    <span className="tabular hidden text-[13px] text-muted-foreground sm:block">−{money(p.tds)}</span>
                    <span className="tabular text-[13px] font-semibold sm:text-end">{money(p.net)}</span>
                    <ChevronDown className={cn('size-4 text-faint transition-transform', isOpen && 'rotate-180')} aria-hidden />
                  </button>
                  {isOpen ? (
                    <div className="bg-surface-2/50 px-4 pb-3 pt-1 text-xs">
                      <p className="mb-2 text-muted-foreground">{t('breakdown', { gross: money(p.gross), tds: money(p.tds), net: money(p.net) })}</p>
                      <ul className="grid gap-1">
                        {p.lines.map((l) => (
                          <li key={l.id} className="flex justify-between gap-3"><span>{name(l.tenant_id)} · {l.period_month ? f.dateTime(new Date(`${l.period_month.slice(0, 7)}-01T00:00:00Z`), { month: 'short', year: 'numeric' }) : '—'}</span><span className="tabular">{money(l.amount_paise ?? 0)}</span></li>
                        ))}
                      </ul>
                      <Badge size="sm" tone="success" className="mt-2">{t('credited', { last4: asString(bank.account_last4) || '—' })}</Badge>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <p className="mt-3 text-xs text-faint">{t('footnote')}</p>
    </>
  );
}
