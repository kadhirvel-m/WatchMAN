'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Banknote, CircleDollarSign, Hourglass, Undo2 } from 'lucide-react';
import { formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { Time } from '@/components/common/time';
import { NotInApi, PanelCard } from '@/features/admin-shared/components';
import { useAllDealers, useLookups } from '@/features/admin-shared/queries';
import { Table, TBody, TD, TH, THead, TR } from '@/features/admin-shared/table';
import { COMMISSION_STATUSES, COMMISSION_TONE, payoutsOf, sumBy, useAllCommissions } from './dealer-data';

interface Row {
  id: string;
  month: string;
  dealer: string;
  dealerId: string;
  customer: string;
  base: number;
  rate: number;
  amount: number;
  status: string;
  payout: string;
}

/** Platform-wide dealer commissions and payouts (P&L of the channel). */
export function CommissionsView() {
  const t = useTranslations('commissionsAdmin');
  const td = useTranslations('dealersAdmin');
  const tc = useTranslations('common');
  const f = useFormatter();
  const locale = useLocale();
  const dealers = useAllDealers();
  const comm = useAllCommissions(dealers.data);
  const look = useLookups();
  const all = useMemo(() => comm.data ?? [], [comm.data]);
  const rows = useMemo<Row[]>(
    () =>
      all.map((r) => ({
        id: r.id ?? '',
        month: r.period_month ?? '',
        dealer: look.dealerName(r.dealer_id),
        dealerId: r.dealer_id ?? '',
        customer: look.tenantName(r.tenant_id),
        base: r.base_paise ?? 0,
        rate: r.rate_bps ?? 0,
        amount: r.amount_paise ?? 0,
        status: r.status ?? 'accrued',
        payout: r.payout_ref ?? '',
      })),
    [all, look],
  );
  const payouts = payoutsOf(all);
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('month', { id: 'month', cell: (c) => <span className="whitespace-nowrap">{c.getValue() ? f.dateTime(new Date(c.getValue()), { month: 'short', year: 'numeric' }) : '—'}</span> }),
      h.accessor('dealer', {
        id: 'dealer',
        filterFn: 'inSet',
        cell: (c) => (
          <Link href={`/admin/dealers/${c.row.original.dealerId}?tab=commissions`} className="font-medium hover:underline">
            {c.getValue()}
          </Link>
        ),
      }),
      h.accessor('customer', { id: 'customer' }),
      h.accessor('base', { id: 'base', cell: (c) => <span className="tabular">{formatPaise(c.getValue(), locale)}</span> }),
      h.accessor('rate', { id: 'rate', cell: (c) => <span className="tabular">{f.number(c.getValue() / 10000, { style: 'percent', maximumFractionDigits: 2 })}</span> }),
      h.accessor('amount', { id: 'amount', cell: (c) => <span className="tabular font-medium">{formatPaise(c.getValue(), locale)}</span> }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={COMMISSION_TONE[c.getValue()] ?? 'neutral'}>{td(`commission.${c.getValue()}`)}</Badge> }),
      h.accessor('payout', { id: 'payout', cell: (c) => <span className="font-mono text-xs text-muted-foreground">{c.getValue() || '—'}</span> }),
    ],
    [h, f, locale, td],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    month: { label: t('cols.month') },
    dealer: { label: t('cols.dealer'), pinned: true },
    customer: { label: t('cols.customer') },
    base: { label: t('cols.base'), align: 'end', csv: (r) => (r.base / 100).toFixed(2) },
    rate: { label: t('cols.rate'), align: 'end', csv: (r) => r.rate / 100 },
    amount: { label: t('cols.amount'), align: 'end', csv: (r) => (r.amount / 100).toFixed(2) },
    status: { label: tc('status') },
    payout: { label: t('cols.payout') },
  };
  return (
    <div data-testid="commissions">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={td('commission.accrued')} icon={<Hourglass />} loading={comm.isPending} value={formatPaise(sumBy(all, 'accrued'), locale)} hint={t('accruedHint')} />
        <Stat label={td('commission.approved')} icon={<CircleDollarSign />} loading={comm.isPending} value={formatPaise(sumBy(all, 'approved'), locale)} hint={t('approvedHint')} />
        <Stat label={td('commission.paid')} icon={<Banknote />} loading={comm.isPending} value={formatPaise(sumBy(all, 'paid'), locale)} hint={t('paidHint', { n: payouts.length })} />
        <Stat label={td('commission.clawed_back')} icon={<Undo2 />} loading={comm.isPending} value={formatPaise(sumBy(all, 'clawed_back'), locale)} emphasis={sumBy(all, 'on_hold') ? 'warning' : undefined} hint={t('heldHint', { amount: formatPaise(sumBy(all, 'on_hold'), locale) })} />
      </section>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[1fr_22rem]">
        <Card className="overflow-hidden">
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id}
            label={t('title')}
            urlKey="cm"
            defaultSort="-month"
            pageSize={25}
            csvName="watchman-dealer-commissions"
            loading={comm.isPending}
            error={comm.error}
            onRetry={comm.refetch}
            emptyTitle={t('empty')}
            facets={[
              { columnId: 'status', label: tc('status'), options: COMMISSION_STATUSES.map((s) => ({ value: s, label: td(`commission.${s}`) })) },
              { columnId: 'dealer', label: t('cols.dealer'), options: (dealers.data ?? []).map((d) => ({ value: d.name ?? '', label: d.name ?? '' })) },
            ]}
          />
        </Card>
        <div className="grid content-start gap-4">
          <PanelCard title={t('payouts')} description={t('payoutsHint')} query={comm}>
            {payouts.length === 0 ? (
              <p className="text-xs text-faint">{t('noPayouts')}</p>
            ) : (
              <Table label={t('payouts')}>
                <THead>
                  <TR>
                    <TH>{t('cols.payout')}</TH>
                    <TH className="text-end">{t('cols.amount')}</TH>
                  </TR>
                </THead>
                <TBody>
                  {payouts.map((p) => (
                    <TR key={p.ref}>
                      <TD>
                        <span className="block font-mono text-xs">{p.ref}</span>
                        <span className="text-xs text-faint">
                          {look.dealerName(p.dealerId)} · <Time value={p.paidAt} mode="date" />
                        </span>
                      </TD>
                      <TD className="tabular text-end">{formatPaise(p.amount, locale)}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            )}
          </PanelCard>
          <NotInApi>{t('notInApi')}</NotInApi>
        </div>
      </div>
    </div>
  );
}
