'use client';
/**
 * /footfall — BL-19: walk-ins, conversion (bills ÷ entries, only when the ERP sends bills), busiest hours as a
 * weekday × hour heat map, and this period against the previous one. Counts only — no identities are kept.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Download, DoorOpen, Receipt, TrendingUp, Users } from 'lucide-react';
import Link from 'next/link';
import { get } from '@/lib/api/client';
import { downloadCsv } from '@/lib/csv';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { AreaTrendChart } from '@/components/ds/charts';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '@/components/ds/table';
import { useFmt } from '@/features/monitor-shared/format';
import { RangeControls, rangeQuery, useRangeWindow } from '@/features/monitor-shared/range';
import { MonError, Section, StatGrid } from '@/features/monitor-shared/ui';

const IST = 330 * 60_000;
const OPEN_HOURS = Array.from({ length: 13 }, (_, i) => i + 9); // 09:00–21:00 IST

export const pctDelta = (cur: number, prev: number | null | undefined) => (prev ? (cur - prev) / prev : null);

/** weekday (0 = Mon) × hour → entries, from hourly buckets in IST */
export function heatGrid(buckets: readonly { start: string; entries: number }[]) {
  const grid = Array.from({ length: 7 }, () => new Map<number, number>());
  for (const b of buckets) {
    const d = new Date(Date.parse(b.start) + IST);
    const wd = (d.getUTCDay() + 6) % 7;
    const h = d.getUTCHours();
    grid[wd]!.set(h, (grid[wd]!.get(h) ?? 0) + b.entries);
  }
  return grid;
}

export function FootfallView() {
  const t = useTranslations('footfall');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const w = useRangeWindow('7d');
  const q = useQuery({ queryKey: ['analytics', 'footfall', rangeQuery(w)], queryFn: () => get('/analytics/footfall', { query: rangeQuery(w) }), staleTime: 120_000 });
  const prev = useQuery({ queryKey: ['analytics', 'footfall', rangeQuery(w, true)], queryFn: () => get('/analytics/footfall', { query: rangeQuery(w, true) }), staleTime: 300_000 });
  const hourly = useQuery({ queryKey: ['analytics', 'footfall', 'hourly', w.from, w.to, w.site], queryFn: () => get('/analytics/footfall', { query: { ...rangeQuery(w), bucket: 'hour' } }), staleTime: 300_000, enabled: w.days > 1 });
  const d = q.data;
  const hasBills = Boolean(d?.buckets.some((b) => b.bills !== null && b.bills !== undefined));
  const series = useMemo(() => {
    const m = new Map<string, { label: string; start: string; entries: number; exits: number }>();
    for (const b of d?.buckets ?? []) {
      if (w.site && b.site_id && b.site_id !== w.site) continue;
      const r = m.get(b.start) ?? { label: w.bucket === 'hour' ? fmt.time(b.start) : fmt.date(b.start, { day: 'numeric', month: 'short' }), start: b.start, entries: 0, exits: 0 };
      r.entries += b.entries;
      r.exits += b.exits;
      m.set(b.start, r);
    }
    return [...m.values()].sort((x, y) => x.start.localeCompare(y.start));
  }, [d, fmt, w.bucket, w.site]);
  const heat = useMemo(() => heatGrid(w.days > 1 ? (hourly.data?.buckets ?? []) : (d?.buckets ?? [])), [hourly.data, d, w.days]);
  const heatVals = heat.flatMap((m) => [...m.values()]).filter((v) => v > 0);
  const heatMax = Math.max(1, ...heatVals);
  const heatMin = heatVals.length ? Math.min(...heatVals) : 0;
  /** 12–100% tint, stretched between the quietest and busiest hour so differences show. */
  const heatTint = (v: number) => Math.round(12 + (heatMax === heatMin ? 1 : (v - heatMin) / (heatMax - heatMin)) * 88);
  const bySite = useMemo(() => {
    const m = new Map<string, { entries: number; bills: number; peak: number }>();
    for (const b of d?.buckets ?? []) {
      const k = b.site_id ?? '';
      const r = m.get(k) ?? { entries: 0, bills: 0, peak: 0 };
      r.entries += b.entries;
      r.bills += b.bills ?? 0;
      r.peak = Math.max(r.peak, b.peak_occupancy ?? 0);
      m.set(k, r);
    }
    return [...m.entries()].map(([id, r]) => ({ id, name: d?.sites.find((s) => s.site_id === id)?.name ?? id, ...r })).sort((a, b) => b.entries - a.entries);
  }, [d]);
  const tot = d?.totals;
  const delta = pctDelta(tot?.entries ?? 0, prev.data?.totals.entries);
  const csv = () => downloadCsv(`footfall-${w.from.slice(0, 10)}.csv`, [[t('csv.start'), t('csv.entries'), t('csv.exits'), t('csv.bills'), t('csv.conversion')], ...(d?.buckets ?? []).map((b) => [b.start, b.entries, b.exits, b.bills ?? '', b.conversion_rate ?? ''])]);

  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          <Button variant="outline" size="sm" onClick={csv} disabled={!d?.buckets.length}>
            <Download aria-hidden />
            {tg('csv')}
          </Button>
        }
      />
      <Card className="mb-4 p-3"><RangeControls w={w} /></Card>
      {q.error && !d ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <>
          <StatGrid label={t('summary')}>
            <Stat label={t('stats.entries')} value={fmt.num(tot?.entries ?? 0)} loading={q.isPending} icon={<Users />} hint={delta === null ? tg('vsPrev') : t('delta', { pct: fmt.pct(Math.abs(delta)), dir: delta >= 0 ? 'up' : 'down' })} />
            <Stat label={t('stats.conversion')} value={hasBills ? fmt.pct(tot?.conversion_rate, 1) : tg('noValue')} loading={q.isPending} icon={<Receipt />} hint={hasBills ? t('stats.bills', { count: tot?.bills ?? 0 }) : t('noBills')} />
            <Stat label={t('stats.peakHour')} value={tot?.peak_hour === null || tot?.peak_hour === undefined ? tg('noValue') : `${String(tot.peak_hour).padStart(2, '0')}:00`} loading={q.isPending} icon={<TrendingUp />} />
            <Stat label={t('stats.exits')} value={fmt.num(tot?.exits ?? 0)} loading={q.isPending} icon={<DoorOpen />} />
          </StatGrid>
          <div className="grid gap-4 xl:grid-cols-[3fr_2fr]">
            <Section title={t('trend')} description={t('trendHint')}>
              <AreaTrendChart
                data={series}
                series={[
                  { key: 'entries', label: t('csv.entries'), color: 'var(--chart-1)' },
                  { key: 'exits', label: t('csv.exits'), color: 'var(--chart-2)' },
                ]}
                label={t('trendLabel', { total: tot?.entries ?? 0 })}
                height={240}
                loading={q.isPending}
                emptyText={t('empty')}
                tickEvery={w.bucket === 'hour' ? 3 : w.days > 30 ? 10 : w.days > 7 ? 4 : 1}
              />
            </Section>
            <Section title={t('heat')} description={t('heatHint')} data-testid="footfall-heat">
              <div className="scrollbar-thin relative overflow-x-auto">
                <table className="w-full border-separate border-spacing-0.5 text-2xs">
                  <caption className="sr-only">{t('heatCaption')}</caption>
                  <thead>
                    <tr>
                      <th scope="col" className="w-10" />
                      {OPEN_HOURS.map((h) => <th key={h} scope="col" className="font-normal text-faint tabular-nums">{h}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {heat.map((row, wd) => (
                      <tr key={wd}>
                        <th scope="row" className="pe-1 text-start font-normal text-muted-foreground">{t(`weekdays.${wd}` as 'weekdays.0')}</th>
                        {OPEN_HOURS.map((h) => {
                          const v = row.get(h) ?? 0;
                          return (
                            <td key={h} title={t('heatCell', { count: v, hour: h })} className="h-6 min-w-6 rounded-sm text-center text-[9px] tabular-nums" style={{ background: v ? `color-mix(in oklab, var(--chart-1) ${heatTint(v)}%, transparent)` : 'var(--surface-2)' }}>
                              <span className="sr-only">{t('heatCell', { count: v, hour: h })}</span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          </div>
          <Section title={t('sites')} className="mt-4">
            {!hasBills ? (
              <p className="mb-3 rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground" role="note">
                {t('noBillsLong')}{' '}
                <Link href="/integrations" className="font-medium text-primary hover:underline">{t('connectErp')}</Link>
              </p>
            ) : null}
            <TableScroll>
              <Table>
                <THead>
                  <Tr>
                    <Th>{tg('site')}</Th>
                    <Th className="text-end">{t('csv.entries')}</Th>
                    {hasBills ? <Th className="text-end">{t('csv.bills')}</Th> : null}
                    {hasBills ? <Th className="text-end">{t('csv.conversion')}</Th> : null}
                    <Th className="text-end">{t('peakInside')}</Th>
                  </Tr>
                </THead>
                <TBody>
                  {bySite.map((s) => (
                    <Tr key={s.id}>
                      <Td className="font-medium">{s.name}</Td>
                      <Td className="text-end tabular-nums">{fmt.num(s.entries)}</Td>
                      {hasBills ? <Td className="text-end tabular-nums">{fmt.num(s.bills)}</Td> : null}
                      {hasBills ? <Td className="text-end tabular-nums">{fmt.pct(s.entries ? s.bills / s.entries : null, 1)}</Td> : null}
                      <Td className="text-end tabular-nums">{fmt.num(s.peak)}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableScroll>
          </Section>
          <p className="mt-3 text-xs text-muted-foreground">{t('privacy')}</p>
        </>
      )}
    </>
  );
}
