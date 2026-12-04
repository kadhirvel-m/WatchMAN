'use client';
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { BrainCircuit, CalendarRange, IndianRupee, Receipt, TrendingUp } from 'lucide-react';
import { AI_PROVIDERS, AI_TASKS } from '@/lib/api/types';
import { formatPaise } from '@/lib/utils';
import { Badge } from '@/components/ds/badge';
import { buttonVariants } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { ChartLegend, DonutChart, StackedBarChart } from '@/components/ds/charts';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { SegmentedControl } from '@/components/ds/tabs';
import { Stat } from '@/components/ds/stat';
import { LiveStamp, Meter, PanelCard } from '@/features/admin-shared/components';
import { useAiUsage, useAllCameras, useAllTenants } from '@/features/admin-shared/queries';
import { useAiPolicies } from './ai-providers-view';
import { costByDayAndKey, costRows, monthProjection, type CostWindow } from './ai-cost-data';

const PROVIDER_COLORS = ['var(--chart-1)', 'var(--chart-2)', 'var(--chart-3)', 'var(--chart-4)', 'var(--chart-5)', 'var(--success)', 'var(--destructive)', 'var(--muted-foreground)'];

export function AiCostView() {
  const t = useTranslations('aiCost');
  const ta = useTranslations('aiProviders');
  const f = useFormatter();
  const locale = useLocale();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const usage = useAiUsage();
  const tenants = useAllTenants();
  const cams = useAllCameras();
  const policies = useAiPolicies();
  const [win, setWin] = useState<CostWindow>(14);
  const rows = useMemo(() => usage.data ?? [], [usage.data]);
  const name = (p: string) => (ta.has(`providerNames.${p}`) ? ta(`providerNames.${p}`) : p);
  const taskName = (k: string) => (ta.has(`tasks.${k}`) ? ta(`tasks.${k}`) : k);

  const days = useMemo(() => costByDayAndKey(rows, 'provider', now, win), [rows, now, win]);
  const providersSeen = AI_PROVIDERS.filter((p) => days.some((d) => (d.byKey[p] ?? 0) > 0));
  const series = providersSeen.map((p, i) => ({ key: p, label: name(p), color: PROVIDER_COLORS[i % PROVIDER_COLORS.length]! }));
  const chartData = days.map((d) => ({ label: f.dateTime(new Date(d.day), { day: 'numeric', month: 'short' }), ...Object.fromEntries(providersSeen.map((p) => [p, Math.round((d.byKey[p] ?? 0) / 100)])) }));
  const total = days.reduce((s, d) => s + d.total, 0);
  const today = days.at(-1)?.total ?? 0;
  const projection = monthProjection(rows, now);
  const budgetMonth = (policies.data ?? []).filter((p) => !p.tenant_id).reduce((s, p) => s + (p.monthly_budget_paise ?? (p.daily_budget_paise ?? 0) * 30), 0);
  const verifyCalls = rows.filter((u) => u.task === 'verify' && Date.parse(u.at ?? '') > now - win * 86_400_000);
  const perVerify = verifyCalls.length ? verifyCalls.reduce((s, u) => s + (u.cost_paise ?? 0), 0) / verifyCalls.length : null;

  const byTask = AI_TASKS.map((k, i) => ({ key: k, label: taskName(k), color: PROVIDER_COLORS[i % PROVIDER_COLORS.length]!, value: rows.filter((u) => u.task === k && Date.parse(u.at ?? '') > now - win * 86_400_000).reduce((s, u) => s + (u.cost_paise ?? 0), 0) })).filter((x) => x.value > 0);

  const tenantRows = useMemo(() => costRows(rows, tenants.data ?? [], cams.data ?? [], now, win), [rows, tenants.data, cams.data, now, win]);
  const h = useMemo(() => gridColumnHelper<(typeof tenantRows)[number]>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', { id: 'name', cell: (c) => <Link href={`/admin/tenants/${c.row.original.id}?tab=ai`} className="font-medium hover:underline">{c.getValue()}</Link> }),
      h.accessor('calls', { id: 'calls', cell: (c) => <span className="tabular">{f.number(c.getValue())}</span> }),
      h.accessor('cost', { id: 'cost', cell: (c) => <span className="tabular font-medium">{formatPaise(Math.round(c.getValue()), locale)}</span> }),
      h.accessor('perCamera', { id: 'perCamera', cell: (c) => <span className="tabular">{c.getValue() === null ? '—' : formatPaise(Math.round(c.getValue()!), locale)}</span> }),
      h.accessor('fallbackRate', { id: 'fallbackRate', cell: (c) => <span className="tabular">{f.number(c.getValue(), { style: 'percent', maximumFractionDigits: 1 })}</span> }),
      h.accessor('topTask', { id: 'topTask', cell: (c) => (c.getValue() ? <Badge size="sm">{taskName(c.getValue())}</Badge> : '—') }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [h, f, locale],
  );
  const info: Record<string, GridColumnInfo<(typeof tenantRows)[number]>> = {
    name: { label: t('cols.customer'), pinned: true },
    calls: { label: t('cols.calls'), align: 'end' },
    cost: { label: t('cols.cost'), align: 'end', csv: (r) => (r.cost / 100).toFixed(2) },
    perCamera: { label: t('cols.perCamera'), align: 'end', csv: (r) => (r.perCamera === null ? '' : (r.perCamera / 100).toFixed(2)) },
    fallbackRate: { label: t('cols.fallbackRate'), align: 'end', csv: (r) => r.fallbackRate.toFixed(3) },
    topTask: { label: t('cols.topTask') },
  };

  return (
    <div data-testid="ai-cost">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        meta={<LiveStamp at={usage.dataUpdatedAt || null} onRefresh={() => void usage.refetch()} refreshing={usage.isFetching} />}
        actions={
          <>
            <SegmentedControl label={t('window')} value={String(win)} onValueChange={(v) => setWin(Number(v) as CostWindow)} options={[7, 14, 30].map((d) => ({ value: String(d), label: t('days', { n: d }) }))} />
            <Link href="/admin/ai" className={buttonVariants({ variant: 'secondary', size: 'sm' })}><BrainCircuit aria-hidden />{t('providersLink')}</Link>
          </>
        }
      />
      <section aria-label={t('summary')} className="mb-4 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 xl:grid-cols-4">
        <Stat label={t('stats.total', { n: win })} icon={<IndianRupee />} loading={usage.isPending} value={formatPaise(Math.round(total), locale)} hint={t('stats.today', { amount: formatPaise(Math.round(today), locale) })} />
        <Stat label={t('stats.projection')} icon={<TrendingUp />} loading={usage.isPending} value={formatPaise(Math.round(projection), locale)} hint={budgetMonth ? t('stats.ofBudget', { budget: formatPaise(budgetMonth, locale) }) : t('stats.noBudget')} />
        <Stat label={t('stats.perVerify')} icon={<Receipt />} loading={usage.isPending} value={perVerify === null ? '—' : formatPaise(Math.round(perVerify), locale)} hint={t('stats.perVerifyHint', { n: f.number(verifyCalls.length) })} />
        <Stat label={t('stats.customers')} icon={<CalendarRange />} loading={usage.isPending || tenants.isPending} value={f.number(tenantRows.filter((r) => r.calls > 0).length)} hint={t('stats.customersHint')} />
      </section>
      {budgetMonth ? (
        <Card className="mb-4 grid gap-2 p-4">
          <span className="text-xs text-muted-foreground">{t('budgetMeter')}</span>
          <Meter value={Math.round((projection / budgetMonth) * 100)} label={t('budgetMeter')} warnAt={80} dangerAt={100} />
        </Card>
      ) : null}
      <div className="mb-4 grid gap-4 xl:grid-cols-[2fr_1fr]">
        <PanelCard title={t('byProvider')} description={t('byProviderHint')} query={usage}>
          <StackedBarChart label={t('byProvider')} data={chartData} series={series} height={240} totalLabel={t('total')} tickEvery={win > 14 ? 3 : 2} />
          <ChartLegend series={series} className="mt-2 flex flex-wrap gap-3" />
        </PanelCard>
        <PanelCard title={t('byTask')} description={t('byTaskHint')} query={usage}>
          <div className="flex flex-wrap items-center gap-5">
            <DonutChart label={t('byTask')} data={byTask} centerValue={`₹${f.number(total / 100, { notation: 'compact', maximumFractionDigits: 1 })}`} centerLabel={t('days', { n: win })} size={132} />
            <ChartLegend series={byTask.map((x) => ({ ...x, value: formatPaise(Math.round(x.value), locale) }))} className="grid gap-1" />
          </div>
        </PanelCard>
      </div>
      <Card className="overflow-hidden">
        <DataGrid
          data={tenantRows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('byCustomer')}
          urlKey="aic"
          defaultSort="-cost"
          pageSize={25}
          csvName="watchman-ai-cost"
          searchPlaceholder={t('search')}
          loading={usage.isPending || tenants.isPending}
          error={usage.error ?? tenants.error}
          onRetry={() => { void usage.refetch(); void tenants.refetch(); }}
          emptyTitle={t('empty')}
        />
      </Card>
    </div>
  );
}
