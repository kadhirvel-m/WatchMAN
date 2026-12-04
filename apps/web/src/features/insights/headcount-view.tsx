'use client';
/**
 * /headcount — BL-29: people counted per zone, by hour and by shift, against what the contractor claimed.
 * Counts only; no identities kept. Shift table exports to CSV for contractor billing disputes.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Download, HardHat, Users } from 'lucide-react';
import { get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { downloadCsv } from '@/lib/csv';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { AreaTrendChart } from '@/components/ds/charts';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { istDay, useFmt } from '@/features/monitor-shared/format';
import { RangeControls, rangeQuery, useRangeWindow } from '@/features/monitor-shared/range';
import { MonError, Section, StatGrid } from '@/features/monitor-shared/ui';

type Occ = ResponseOf<'/analytics/occupancy', 'get'>;
type ShiftRow = Occ['shifts'][number] & { id: string; zone: string; gap: number | null };

/** counted − claimed (negative = fewer people seen than billed) */
export const shiftGap = (s: { avg: number; claimed?: number | null }) => (s.claimed === null || s.claimed === undefined ? null : Math.round(s.avg) - s.claimed);

export function HeadcountView() {
  const t = useTranslations('insights.headcount');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const w = useRangeWindow('7d', ['today', '7d', '30d']);
  const q = useQuery({ queryKey: ['analytics', 'occupancy', rangeQuery(w)], queryFn: () => get('/analytics/occupancy', { query: rangeQuery(w) }), staleTime: 120_000 });
  const zones = q.data?.zones ?? [];
  const [zone, setZone] = useState('all');
  const zoneName = (id: string) => zones.find((z) => z.zone_id === id)?.name ?? id;
  const series = useMemo(() => {
    const hourly = new Map<string, { avg: number; peak: number }>();
    for (const b of q.data?.buckets ?? []) {
      if (zone !== 'all' && b.zone_id !== zone) continue;
      const r = hourly.get(b.start) ?? { avg: 0, peak: 0 };
      r.avg += b.avg;
      r.peak += b.peak;
      hourly.set(b.start, r);
    }
    const out = new Map<string, { label: string; sum: number; n: number; peak: number }>();
    for (const [start, v] of [...hourly.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const key = w.bucket === 'hour' ? start : istDay(Date.parse(start));
      const r = out.get(key) ?? { label: w.bucket === 'hour' ? fmt.time(start) : fmt.date(start, { day: 'numeric', month: 'short' }), sum: 0, n: 0, peak: 0 };
      r.sum += v.avg;
      r.n += 1;
      r.peak = Math.max(r.peak, v.peak);
      out.set(key, r);
    }
    return [...out.values()].map((v) => ({ label: v.label, avg: Math.round((v.sum / v.n) * 10) / 10, peak: v.peak }));
  }, [q.data, zone, fmt, w.bucket]);
  const rows: ShiftRow[] = useMemo(() => (q.data?.shifts ?? []).filter((s) => zone === 'all' || s.zone_id === zone).map((s) => ({ ...s, id: `${s.date}|${s.shift}|${s.zone_id}`, zone: zoneName(s.zone_id), gap: shiftGap(s) })), [q.data, zone]); // eslint-disable-line react-hooks/exhaustive-deps
  const short = rows.filter((r) => r.gap !== null && r.gap < 0);
  const peak = Math.max(0, ...series.map((s) => s.peak));
  const h = useMemo(() => gridColumnHelper<ShiftRow>(), []);
  const columns = useMemo(
    () => [
      h.accessor('date', { id: 'date', cell: (c) => <span className="tabular-nums">{fmt.date(`${c.getValue()}T12:00:00+05:30`, { day: 'numeric', month: 'short', weekday: 'short' })}</span> }),
      h.accessor('shift', { id: 'shift', filterFn: 'inSet', }),
      h.accessor('zone', { id: 'zone', filterFn: 'inSet' }),
      h.accessor('avg', { id: 'avg', cell: (c) => fmt.num(c.getValue(), { maximumFractionDigits: 1 }) }),
      h.accessor('peak', { id: 'peak', cell: (c) => fmt.num(c.getValue()) }),
      h.accessor((r) => r.claimed ?? null, { id: 'claimed', cell: (c) => (c.getValue() === null ? <span className="text-faint">{tg('noValue')}</span> : fmt.num(c.getValue() as number)) }),
      h.accessor('gap', {
        id: 'gap',
        cell: (c) => {
          const g = c.getValue();
          if (g === null) return <span className="text-faint">{tg('noValue')}</span>;
          return g < 0 ? <Badge size="sm" tone="warning">{t('fewer', { count: -g })}</Badge> : <Badge size="sm" tone="success">{t('ok')}</Badge>;
        },
      }),
    ],
    [h, fmt, t, tg],
  );
  const info: Record<string, GridColumnInfo<ShiftRow>> = {
    date: { label: t('cols.date'), pinned: true, csv: (r) => r.date }, shift: { label: t('cols.shift') }, zone: { label: t('cols.zone') }, avg: { label: t('cols.avg'), align: 'end' },
    peak: { label: t('cols.peak'), align: 'end' }, claimed: { label: t('cols.claimed'), align: 'end' }, gap: { label: t('cols.gap'), csv: (r) => r.gap ?? '' },
  };
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button variant="outline" size="sm" disabled={!rows.length} onClick={() => downloadCsv(`headcount-shifts-${w.from.slice(0, 10)}.csv`, [[t('cols.date'), t('cols.shift'), t('cols.zone'), t('cols.avg'), t('cols.peak'), t('cols.claimed'), t('cols.gap')], ...rows.map((r) => [r.date, r.shift, r.zone, r.avg, r.peak, r.claimed ?? '', r.gap ?? ''])])}>
            <Download aria-hidden />
            {t('shiftCsv')}
          </Button>
        }
      />
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-3">
        <RangeControls w={w} allowed={['today', '7d', '30d']} />
        <div className="w-48 max-w-full">
          <Select size="sm" label={t('zone')} value={zone} onValueChange={setZone} options={[{ value: 'all', label: t('allZones') }, ...zones.map((z) => ({ value: z.zone_id, label: z.name }))]} />
        </div>
      </Card>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <>
          <StatGrid label={t('summary')}>
            <Stat label={t('stats.peak')} value={fmt.num(peak)} loading={q.isPending} icon={<Users />} />
            <Stat label={t('stats.zones')} value={zones.length} loading={q.isPending} />
            <Stat label={t('stats.shifts')} value={rows.length} loading={q.isPending} />
            <Stat label={t('stats.short')} value={short.length} loading={q.isPending} icon={<HardHat />} hint={t('stats.shortHint')} />
          </StatGrid>
          <Section title={t('trend')} description={t('trendHint')} className="mb-4">
            <AreaTrendChart
              data={series}
              series={[
                { key: 'avg', label: t('cols.avg'), color: 'var(--chart-1)' },
                { key: 'peak', label: t('cols.peak'), color: 'var(--chart-3)' },
              ]}
              label={t('trendLabel', { peak })}
              loading={q.isPending}
              emptyText={t('empty')}
              tickEvery={w.bucket === 'hour' ? 3 : w.days > 7 ? 4 : 1}
            />
          </Section>
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id}
            label={t('shiftsTitle')}
            loading={q.isPending}
            urlKey="hc"
            csvName="headcount"
            defaultSort="-date"
            emptyTitle={t('empty')}
            facets={[
              { columnId: 'shift', label: t('cols.shift'), options: [...new Set(rows.map((r) => r.shift))].map((s) => ({ value: s, label: s })) },
              { columnId: 'zone', label: t('cols.zone'), options: [...new Set(rows.map((r) => r.zone))].map((z) => ({ value: z, label: z })) },
            ]}
          />
          <p className="mt-3 text-xs text-muted-foreground">{t('privacy')}</p>
        </>
      )}
    </>
  );
}
