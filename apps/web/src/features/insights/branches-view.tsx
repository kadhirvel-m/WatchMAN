'use client';
/**
 * /branches — BL-33 branch league: every branch scored on uptime, armed coverage, acknowledgement speed and false
 * alarms; sortable with an 8-week score sparkline. Single-site tenants see an explainer instead.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Building2, Medal, Trophy } from 'lucide-react';
import { get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useSites } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card } from '@/components/ds/card';
import { Sparkline } from '@/components/ds/charts';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { useFmt } from '@/features/monitor-shared/format';
import { RangeControls, useRangeWindow } from '@/features/monitor-shared/range';
import { MonError, StatGrid } from '@/features/monitor-shared/ui';

type Branch = ResponseOf<'/analytics/branches', 'get'>['sites'][number];

/** server ranks may tie or be 0 in the mock: rank by score, ties share a rank */
export function rankBranches<X extends { score: number }>(rows: readonly X[]): (X & { place: number })[] {
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  return sorted.map((r, i) => ({ ...r, place: i > 0 && sorted[i - 1]!.score === r.score ? sorted.findIndex((x) => x.score === r.score) + 1 : i + 1 }));
}

export function BranchesView() {
  const t = useTranslations('insights.branches');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const sites = useSites();
  const w = useRangeWindow('30d', ['7d', '30d', '90d']);
  const q = useQuery({ queryKey: ['analytics', 'branches', w.from, w.to], queryFn: () => get('/analytics/branches', { query: { from: w.from, to: w.to } }), staleTime: 300_000 });
  const rows = useMemo(() => rankBranches(q.data?.sites ?? []), [q.data]);
  const h = useMemo(() => gridColumnHelper<Branch & { place: number }>(), []);
  const columns = useMemo(
    () => [
      h.accessor('place', {
        id: 'place',
        cell: (c) => (c.getValue() <= 3 ? <span className="inline-flex items-center gap-1 font-semibold"><Medal className={c.getValue() === 1 ? 'size-4 text-warning' : 'size-4 text-muted-foreground'} aria-hidden />{c.getValue()}</span> : <span className="tabular-nums">{c.getValue()}</span>),
      }),
      h.accessor('name', { id: 'name', cell: (c) => <span className="font-medium">{c.getValue()}</span> }),
      h.accessor('score', { id: 'score', cell: (c) => <span className="text-base font-semibold tabular-nums">{fmt.num(c.getValue(), { maximumFractionDigits: 0 })}</span> }),
      h.display({ id: 'trend', cell: (c) => <Sparkline data={c.row.original.trend} label={t('trendLabel', { name: c.row.original.name })} tone={(c.row.original.trend.at(-1) ?? 0) >= (c.row.original.trend[0] ?? 0) ? 'success' : 'danger'} /> }),
      h.accessor((r) => r.uptime_pct ?? null, { id: 'uptime', cell: (c) => fmt.pct(c.getValue() === null ? null : (c.getValue() as number) / 100, 1) }),
      h.accessor((r) => r.armed_coverage_pct ?? null, { id: 'armed', cell: (c) => fmt.pct(c.getValue() === null ? null : (c.getValue() as number) / 100, 1) }),
      h.accessor((r) => r.p50_ack_seconds ?? null, { id: 'ack', cell: (c) => fmt.duration(c.getValue() as number | null) }),
      h.accessor((r) => r.false_alarm_rate ?? null, { id: 'fa', cell: (c) => fmt.pct(c.getValue() as number | null) }),
      h.accessor('alerts', { id: 'alerts', cell: (c) => fmt.num(c.getValue()) }),
      h.accessor('real_incidents', { id: 'incidents', cell: (c) => (c.getValue() ? <Badge size="sm" tone="danger">{c.getValue()}</Badge> : <span className="text-faint">0</span>) }),
    ],
    [h, fmt, t],
  );
  const info: Record<string, GridColumnInfo<Branch & { place: number }>> = {
    place: { label: t('cols.place'), pinned: true, align: 'end' }, name: { label: t('cols.branch'), pinned: true }, score: { label: t('cols.score'), align: 'end' }, trend: { label: t('cols.trend'), csv: (r) => r.trend.join(' ') },
    uptime: { label: t('cols.uptime'), align: 'end' }, armed: { label: t('cols.armed'), align: 'end' }, ack: { label: t('cols.ack'), align: 'end' }, fa: { label: t('cols.fa'), align: 'end' },
    alerts: { label: t('cols.alerts'), align: 'end' }, incidents: { label: t('cols.incidents'), align: 'end' },
  };
  const single = (sites.data?.length ?? 0) < 2 && !sites.isPending;
  const best = rows[0];
  const worst = rows.at(-1);
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      {single ? (
        <Card><EmptyState icon={<Building2 />} title={t('single')} description={t('singleHint')} /></Card>
      ) : (
        <>
          <Card className="mb-4 p-3"><RangeControls w={w} allowed={['7d', '30d', '90d']} sites={false} /></Card>
          {q.error && !q.data ? (
            <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
          ) : (
            <>
              <StatGrid label={t('summary')}>
                <Stat label={t('stats.top')} value={best?.name ?? tg('noValue')} loading={q.isPending} icon={<Trophy />} hint={best ? t('scoreOf', { score: Math.round(best.score) }) : undefined} />
                <Stat label={t('stats.bottom')} value={worst && worst !== best ? worst.name : tg('noValue')} loading={q.isPending} hint={worst && worst !== best ? t('scoreOf', { score: Math.round(worst.score) }) : undefined} />
                <Stat label={t('stats.branches')} value={rows.length} loading={q.isPending} icon={<Building2 />} />
                <Stat label={t('stats.incidents')} value={rows.reduce((s, r) => s + r.real_incidents, 0)} loading={q.isPending} />
              </StatGrid>
              <DataGrid data={rows} columns={columns} info={info} getRowId={(r) => r.site_id} label={t('title')} loading={q.isPending} urlKey="league" csvName="branch-league" defaultSort="place" emptyTitle={t('empty')} />
              <p className="mt-3 text-xs text-muted-foreground">{t('scoreNote')}</p>
            </>
          )}
        </>
      )}
    </>
  );
}
