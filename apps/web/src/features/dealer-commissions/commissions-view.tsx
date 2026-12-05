'use client';
import Link from 'next/link';
import { useMemo, useState } from 'react';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { BadgeCheck, CircleDollarSign, Clock4, Landmark } from 'lucide-react';
import type { Commission } from '@/lib/api/types';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ChartLegend, StackedBarChart } from '@/components/ds/charts';
import { DataGrid, gridColumnHelper } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { SegmentedControl } from '@/components/ds/tabs';
import { Time } from '@/components/common/time';
import { formatPaise } from '@/lib/utils';
import { commissionStatus, financialYear, tdsOf, type CommissionStatus } from '@/features/dealer-shared/model';
import { useCommissions, useCustomers } from '@/features/dealer-shared/queries';

export const STATUS_TONE: Record<CommissionStatus, 'neutral' | 'info' | 'success'> = { accrued: 'neutral', approved: 'info', paid: 'success' };
interface Row extends Commission { customer: string; state: CommissionStatus; fy: string }
const col = gridColumnHelper<Row>();

export function DealerCommissions() {
  const t = useTranslations('commissions');
  const td = useTranslations('dealer');
  const f = useFormatter();
  const locale = useLocale();
  const now = useNow().getTime();
  const q = useCommissions();
  const customers = useCustomers();
  const money = (p: number) => formatPaise(p, locale);
  const rows = useMemo<Row[]>(
    () =>
      (q.data ?? []).map((c) => ({
        ...c,
        customer: customers.data?.find((x) => x.id === c.tenant_id)?.name ?? t('unknownCustomer'),
        state: commissionStatus(c),
        fy: financialYear(c.period_month ? `${c.period_month.slice(0, 10)}T00:00:00Z` : new Date(now).toISOString()),
      })),
    [q.data, customers.data, t, now],
  );
  const years = [...new Set(rows.map((r) => r.fy))].sort().reverse();
  const [fy, setFy] = useState<string>('all');
  const inFy = rows.filter((r) => fy === 'all' || r.fy === fy);
  const sum = (s?: CommissionStatus) => inFy.filter((r) => !s || r.state === s).reduce((a, r) => a + (r.amount_paise ?? 0), 0);

  const byMonth = (() => {
    const m = new Map<string, { m: string; title: string; paid: number; approved: number; accrued: number }>();
    for (const r of [...inFy].sort((a, b) => (a.period_month ?? '').localeCompare(b.period_month ?? ''))) {
      const k = (r.period_month ?? '').slice(0, 7);
      const d = new Date(`${k}-01T00:00:00Z`);
      const e = m.get(k) ?? { m: f.dateTime(d, { month: 'short' }), title: f.dateTime(d, { month: 'long', year: 'numeric' }), paid: 0, approved: 0, accrued: 0 };
      e[r.state] += r.amount_paise ?? 0;
      m.set(k, e);
    }
    // ₹ thousand, one decimal: the shared chart's y-axis fits about three digits.
    const kRupees = (paise: number) => Math.round(paise / 10_000) / 10;
    return [...m.values()].map((e) => ({ ...e, paid: kRupees(e.paid), approved: kRupees(e.approved), accrued: kRupees(e.accrued) }));
  })();
  const series = [
    { key: 'paid', label: td('commissionStatus.paid'), color: 'var(--chart-1)' },
    { key: 'approved', label: td('commissionStatus.approved'), color: 'var(--chart-2)' },
    { key: 'accrued', label: td('commissionStatus.accrued'), color: 'var(--chart-4)' },
  ];

  const columns = useMemo(
    () => [
      col.accessor((r) => r.period_month ?? '', { id: 'month', cell: (c) => <span className="tabular">{c.getValue() ? f.dateTime(new Date(`${c.getValue().slice(0, 7)}-01T00:00:00Z`), { month: 'short', year: 'numeric' }) : '—'}</span> }),
      col.accessor('customer', { id: 'customer', filterFn: 'inSet', cell: (c) => (c.row.original.tenant_id ? <Link href={`/dealer/customers/${c.row.original.tenant_id}`} className="hover:text-primary">{c.getValue()}</Link> : c.getValue()) }),
      col.accessor((r) => r.base_paise ?? 0, { id: 'base', cell: (c) => <span className="tabular">{money(c.getValue())}</span> }),
      col.accessor((r) => r.rate_bps ?? 0, { id: 'rate', cell: (c) => <span className="tabular">{f.number(c.getValue() / 10000, { style: 'percent', maximumFractionDigits: 2 })}</span> }),
      col.accessor((r) => r.amount_paise ?? 0, { id: 'amount', cell: (c) => <span className="tabular font-medium">{money(c.getValue())}</span> }),
      col.accessor((r) => tdsOf(r.amount_paise ?? 0), { id: 'tds', cell: (c) => <span className="tabular text-muted-foreground">−{money(c.getValue())}</span> }),
      col.accessor('state', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={STATUS_TONE[c.getValue()]}>{td(`commissionStatus.${c.getValue()}`)}</Badge> }),
      col.accessor((r) => r.payout_ref ?? '', { id: 'ref', cell: (c) => (c.getValue() ? <span className="font-mono text-xs">{c.getValue()}</span> : <span className="text-faint">—</span>) }),
      col.accessor((r) => r.paid_at ?? '', { id: 'paidAt', cell: (c) => <Time value={c.getValue() || null} mode="date" /> }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- money depends on locale only
    [f, td, locale],
  );

  return (
    <>
      <PageHeader
        title={td('commissionsTitle')}
        description={t('subtitle')}
        actions={years.length > 1 ? <SegmentedControl label={t('fyLabel')} value={fy} onValueChange={setFy} options={[{ value: 'all', label: t('allYears') }, ...years.map((y) => ({ value: y, label: `FY ${y}` }))]} /> : undefined}
      />
      <section aria-label={t('totals')} className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat className="overflow-hidden" label={t('kpi.total')} value={money(sum())} icon={<CircleDollarSign />} loading={q.isPending} hint={t('kpi.lines', { count: inFy.length })} />
        <Stat className="overflow-hidden" label={td('commissionStatus.accrued')} value={money(sum('accrued'))} icon={<Clock4 />} loading={q.isPending} hint={t('kpi.accruedHint')} />
        <Stat className="overflow-hidden" label={td('commissionStatus.approved')} value={money(sum('approved'))} icon={<BadgeCheck />} loading={q.isPending} hint={t('kpi.approvedHint')} />
        <Stat className="overflow-hidden" label={td('commissionStatus.paid')} value={money(sum('paid'))} icon={<Landmark />} loading={q.isPending} hint={t('kpi.paidHint', { tds: money(tdsOf(sum('paid'))) })} />
      </section>
      <Card className="mb-4">
        <CardHeader title={t('byMonth')} description={t('byMonthHint')} actions={<ChartLegend series={series} className="hidden sm:flex" />} />
        <CardContent className="pt-1">
          <StackedBarChart data={byMonth} series={series} xKey="m" titleKey="title" label={t('byMonth')} height={200} loading={q.isPending} emptyText={t('empty')} totalLabel={t('total')} />
        </CardContent>
      </Card>
      <DataGrid
        data={inFy}
        columns={columns}
        getRowId={(r) => r.id ?? ''}
        label={t('statement')}
        urlKey="com"
        csvName={`commissions-${fy}`}
        defaultSort="-month"
        loading={q.isPending}
        error={q.error && !q.data ? q.error : undefined}
        onRetry={() => void q.refetch()}
        emptyTitle={td('noCommissions')}
        emptyDescription={t('emptyHint')}
        info={{
          month: { label: td('period'), pinned: true },
          customer: { label: td('business') },
          base: { label: t('base'), align: 'end', csv: (r) => (r.base_paise ?? 0) / 100 },
          rate: { label: td('rate'), align: 'end', csv: (r) => (r.rate_bps ?? 0) / 100 },
          amount: { label: td('amount'), align: 'end', csv: (r) => (r.amount_paise ?? 0) / 100 },
          tds: { label: t('tds'), align: 'end', csv: (r) => tdsOf(r.amount_paise ?? 0) / 100 },
          status: { label: td('status'), csv: (r) => td(`commissionStatus.${r.state}`) },
          ref: { label: t('ref') },
          paidAt: { label: t('paidAt') },
        }}
        facets={[
          { columnId: 'status', label: td('status'), options: (['accrued', 'approved', 'paid'] as const).map((s) => ({ value: s, label: td(`commissionStatus.${s}`) })) },
          { columnId: 'customer', label: td('business'), options: [...new Set(rows.map((r) => r.customer))].map((c) => ({ value: c, label: c })) },
        ]}
      />
      <p className="mt-3 text-xs text-faint">{t('footnote')}</p>
    </>
  );
}
