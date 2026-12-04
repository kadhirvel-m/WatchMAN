'use client';
/**
 * /service-times — BL-17 time to greet: how long a customer waits at each counter before a staff member reaches them,
 * against that counter's threshold, plus walk-aways (abandoned). Needs customer + staff zones drawn on the camera.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Footprints, Hand, Timer, TriangleAlert } from 'lucide-react';
import { get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card } from '@/components/ds/card';
import { StackedBarChart } from '@/components/ds/charts';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { useFmt } from '@/features/monitor-shared/format';
import { RangeControls, rangeQuery, useRangeWindow } from '@/features/monitor-shared/range';
import { MonError, Section, StatGrid } from '@/features/monitor-shared/ui';

type Counter = ResponseOf<'/analytics/service-times', 'get'>['counters'][number] & { id: string; site: string };

/** weighted median-of-medians across counters (weights = visits) */
export function overallMedian(rows: readonly { visits: number; median_greet_s?: number | null }[]): number | null {
  const pts = rows.filter((r) => r.median_greet_s !== null && r.median_greet_s !== undefined && r.visits > 0).sort((a, b) => a.median_greet_s! - b.median_greet_s!);
  const total = pts.reduce((s, r) => s + r.visits, 0);
  let acc = 0;
  for (const r of pts) {
    acc += r.visits;
    if (acc >= total / 2) return r.median_greet_s!;
  }
  return null;
}

export function ServiceTimesView() {
  const t = useTranslations('insights.greet');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const w = useRangeWindow('7d', ['today', '7d', '30d']);
  const q = useQuery({ queryKey: ['analytics', 'service-times', rangeQuery(w)], queryFn: () => get('/analytics/service-times', { query: rangeQuery(w) }), staleTime: 120_000 });
  const rows: Counter[] = useMemo(() => (q.data?.counters ?? []).map((c) => ({ ...c, id: c.zone_id, site: names.site(c.site_id) })), [q.data, names]);
  const visits = rows.reduce((s, r) => s + r.visits, 0);
  const abandoned = rows.reduce((s, r) => s + r.abandoned, 0);
  const median = overallMedian(rows);
  const over = rows.filter((r) => (r.median_greet_s ?? 0) > r.threshold_s);
  const chart = rows.map((r) => ({ label: r.name, within: Math.min(r.median_greet_s ?? 0, r.threshold_s), over: Math.max(0, (r.median_greet_s ?? 0) - r.threshold_s) }));
  const h = useMemo(() => gridColumnHelper<Counter>(), []);
  const columns = useMemo(
    () => [
      h.accessor('name', { id: 'name', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
      h.accessor('site', { id: 'site' }),
      h.accessor('visits', { id: 'visits', cell: (c) => fmt.num(c.getValue()) }),
      h.accessor((r) => r.median_greet_s ?? null, {
        id: 'median',
        cell: (c) => {
          const v = c.getValue() as number | null;
          const late = v !== null && v > c.row.original.threshold_s;
          return <span className={late ? 'font-medium text-warning' : undefined}>{fmt.duration(v)}</span>;
        },
      }),
      h.accessor((r) => r.p90_greet_s ?? null, { id: 'p90', cell: (c) => fmt.duration(c.getValue() as number | null) }),
      h.accessor('threshold_s', { id: 'threshold', cell: (c) => fmt.duration(c.getValue()) }),
      h.accessor((r) => (r.visits ? r.abandoned / r.visits : 0), { id: 'abandoned', cell: (c) => <span title={t('abandonedCount', { count: c.row.original.abandoned })}>{fmt.pct(c.getValue() as number, 1)}</span> }),
      h.accessor('alerts', { id: 'alerts', cell: (c) => (c.getValue() ? <Badge size="sm" tone="warning"><TriangleAlert aria-hidden />{c.getValue()}</Badge> : <span className="text-faint">0</span>) }),
    ],
    [h, fmt, t],
  );
  const info: Record<string, GridColumnInfo<Counter>> = {
    name: { label: t('cols.counter'), pinned: true }, site: { label: tg('site') }, visits: { label: t('cols.visits'), align: 'end' }, median: { label: t('cols.median'), align: 'end', csv: (r) => r.median_greet_s ?? '' },
    p90: { label: t('cols.p90'), align: 'end', csv: (r) => r.p90_greet_s ?? '' }, threshold: { label: t('cols.threshold'), align: 'end' }, abandoned: { label: t('cols.abandoned'), align: 'end', csv: (r) => r.abandoned }, alerts: { label: t('cols.alerts'), align: 'end' },
  };
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-4 p-3"><RangeControls w={w} allowed={['today', '7d', '30d']} /></Card>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : !q.isPending && rows.length === 0 ? (
        <Card>
          <EmptyState icon={<Hand />} title={t('notSetUp')} description={t('notSetUpHint')} action={<Link href="/cameras" className="text-sm font-medium text-primary hover:underline">{t('drawZones')}</Link>} />
        </Card>
      ) : (
        <>
          <StatGrid label={t('summary')}>
            <Stat label={t('stats.median')} value={fmt.duration(median)} loading={q.isPending} icon={<Timer />} />
            <Stat label={t('stats.visits')} value={fmt.num(visits)} loading={q.isPending} icon={<Footprints />} />
            <Stat label={t('stats.abandoned')} value={fmt.pct(visits ? abandoned / visits : null, 1)} loading={q.isPending} hint={t('abandonedCount', { count: abandoned })} />
            <Stat label={t('stats.over')} value={`${over.length}/${rows.length}`} loading={q.isPending} icon={<TriangleAlert />} hint={t('stats.overHint')} />
          </StatGrid>
          <Section title={t('chart')} description={t('chartHint')} className="mb-4">
            <StackedBarChart
              data={chart}
              series={[
                { key: 'within', label: t('within'), color: 'var(--chart-1)' },
                { key: 'over', label: t('over'), color: 'var(--warning)' },
              ]}
              label={t('chartLabel')}
              height={220}
              loading={q.isPending}
              emptyText={t('notSetUp')}
            />
          </Section>
          <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.id} label={t('title')} loading={q.isPending} urlKey="greet" csvName="time-to-greet" defaultSort="-median" emptyTitle={t('notSetUp')} />
        </>
      )}
    </>
  );
}
