'use client';
/**
 * /vehicles — gate vehicle log for logistics sites (BL-26, BL-31): on site vs exited, detention over the limit,
 * low plate-read confidence, ERP match (expected trip / e-way bill) with a reconcile action, and the gate queue
 * (average and p90 wait) from GET /analytics/queues.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Clock, GitCompareArrows, ScanLine, Timer, Truck } from 'lucide-react';
import { get, post } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { AreaTrendChart } from '@/components/ds/charts';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { useVehicles, type Vehicle } from '@/features/monitor-shared/api';
import { DAY, istMidnight, useFmt } from '@/features/monitor-shared/format';
import { MonError, Section, StatGrid, VerticalGate, gateHint, useWriteGate } from '@/features/monitor-shared/ui';

/** Detention clock: a truck inside longer than this is flagged (transporters bill detention after ~4 h). */
export const DETENTION_S = 4 * 3600;
type Row = Vehicle & { site: string; dwell: number; detained: boolean; lowConf: boolean; onSite: boolean };

export function VehiclesView() {
  const t = useTranslations('vehicleLog');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <VerticalGate vertical="logistics">
        <VehiclesInner />
      </VerticalGate>
    </>
  );
}

function VehiclesInner() {
  const t = useTranslations('vehicleLog');
  const tg = useTranslations('monShared');
  const names = useNames();
  const fmt = useFmt();
  const errMsg = useErrorMessage();
  const { can } = useMe();
  const gate = useWriteGate();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const from = new Date(now - 3 * DAY).toISOString();
  const q = useVehicles({ from });
  const queue = useQuery({ queryKey: ['analytics', 'queues', istMidnight(now)], queryFn: () => get('/analytics/queues', { query: { from: new Date(istMidnight(now)).toISOString(), to: new Date(now).toISOString(), bucket: 'hour' } }), staleTime: 120_000 });
  const reconcile = useMutation({
    mutationFn: () => post('/integrations/reconcile', { query: { from: new Date(istMidnight(now)).toISOString(), to: new Date(now).toISOString() } }),
    onSuccess: (r) => toast.success(t('reconciled', { matched: r.matched, seen: r.vehicles_seen, unknown: r.unknown_vehicles?.length ?? 0 })),
    onError: (e) => toast.error(errMsg(e)),
  });
  const rows: Row[] = useMemo(
    () =>
      (q.data ?? []).map((v) => {
        const onSite = !v.exit_at;
        const dwell = v.dwell_seconds ?? Math.max(0, ((v.exit_at ? Date.parse(v.exit_at) : now) - Date.parse(v.entry_at ?? '')) / 1000);
        return { ...v, site: names.site(v.site_id), dwell, onSite, detained: dwell > DETENTION_S, lowConf: (v.plate_confidence ?? 1) < 0.8 };
      }),
    [q.data, names, now],
  );
  const today = rows.filter((r) => Date.parse(r.entry_at ?? '') >= istMidnight(now));
  const chart = useMemo(() => {
    const byStart = new Map<string, { label: string; count: number; wait: number }>();
    for (const b of queue.data?.buckets ?? []) {
      const cur = byStart.get(b.start) ?? { label: fmt.time(b.start), count: 0, wait: 0 };
      cur.count += b.avg_count;
      cur.wait = Math.max(cur.wait, (b.avg_wait_s ?? 0) / 60);
      byStart.set(b.start, cur);
    }
    return [...byStart.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => ({ label: v.label, count: Math.round(v.count * 10) / 10, wait: Math.round(v.wait) }));
  }, [queue.data, fmt]);

  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('plate', {
        id: 'plate',
        cell: (c) => (
          <span className="flex items-center gap-1.5">
            <Link href={`/vehicles/${c.row.original.id}`} className="font-mono font-medium hover:underline" data-testid="vehicle-link">{c.getValue() ?? '—'}</Link>
            {c.row.original.lowConf ? <Badge size="sm" tone="warning" title={t('lowConfHint')}><ScanLine aria-hidden />{fmt.pct(c.row.original.plate_confidence)}</Badge> : null}
          </span>
        ),
      }),
      h.accessor((r) => (r.onSite ? 'on_site' : 'exited'), { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.getValue() === 'on_site' ? 'info' : 'neutral'}>{t(`status.${c.getValue() as 'on_site'}`)}</Badge> }),
      h.accessor('entry_at', { id: 'entry', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.dateTime(c.getValue())}</span> }),
      h.accessor('exit_at', { id: 'exit', sortFn: 'datetime', cell: (c) => (c.getValue() ? <span className="tabular-nums">{fmt.time(c.getValue())}</span> : tg('noValue')) }),
      h.accessor('dwell', {
        id: 'dwell',
        cell: (c) => (
          <span className={c.row.original.detained ? 'inline-flex items-center gap-1 font-medium text-destructive' : ''}>
            {c.row.original.detained ? <Timer className="size-3.5" aria-label={t('detained')} /> : null}
            {fmt.duration(c.getValue())}
          </span>
        ),
      }),
      h.accessor((r) => (r.expected === true ? 'expected' : r.expected === false ? 'unexpected' : 'unknown'), {
        id: 'erp',
        filterFn: 'inSet',
        cell: (c) => <Badge size="sm" tone={c.getValue() === 'expected' ? 'success' : c.getValue() === 'unexpected' ? 'warning' : 'neutral'}>{t(`erp.${c.getValue() as 'expected'}`)}</Badge>,
      }),
      h.accessor((r) => [r.vehicle_class, r.vehicle_color].filter(Boolean).join(' · '), { id: 'kind', cell: (c) => <span className="text-muted-foreground">{c.getValue() || tg('noValue')}</span> }),
      h.accessor('site', { id: 'site', filterFn: 'inSet' }),
    ],
    [h, t, tg, fmt],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    plate: { label: t('cols.plate'), pinned: true }, status: { label: tg('status'), csv: (r) => (r.onSite ? 'on_site' : 'exited') }, entry: { label: t('cols.entry'), csv: (r) => r.entry_at },
    exit: { label: t('cols.exit'), csv: (r) => r.exit_at }, dwell: { label: t('cols.dwell'), align: 'end', csv: (r) => Math.round(r.dwell) }, erp: { label: t('cols.erp'), csv: (r) => String(r.expected) },
    kind: { label: t('cols.kind') }, site: { label: tg('site') },
  };
  return (
    <>
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.onSite')} value={rows.filter((r) => r.onSite).length} loading={q.isPending} icon={<Truck />} />
        <Stat label={t('stats.today')} value={today.length} loading={q.isPending} icon={<Clock />} />
        <Stat label={t('stats.detained')} value={rows.filter((r) => r.detained && r.onSite).length} loading={q.isPending} icon={<Timer />} hint={t('stats.detainedHint', { hours: DETENTION_S / 3600 })} />
        <Stat label={t('stats.wait')} value={queue.data?.totals.avg_wait_s ? fmt.duration(queue.data.totals.avg_wait_s) : tg('noValue')} loading={queue.isPending} hint={queue.data?.totals.p90_wait_s ? t('stats.p90', { time: fmt.duration(queue.data.totals.p90_wait_s) }) : undefined} />
      </StatGrid>
      <Section
        className="mb-4"
        title={t('queue')}
        description={t('queueHint')}
        actions={
          can('integrations:read') || can('vehicles:read') ? (
            <Button size="sm" variant="outline" loading={reconcile.isPending} disabled={!gate.allowed} title={gateHint(tg, gate.reason)} onClick={() => reconcile.mutate()} data-testid="reconcile">
              <GitCompareArrows aria-hidden /> {t('reconcile')}
            </Button>
          ) : undefined
        }
      >
        {queue.error ? (
          <MonError compact error={queue.error} onRetry={() => void queue.refetch()} />
        ) : (
          <AreaTrendChart
            data={chart}
            series={[{ key: 'count', label: t('queueCount'), color: 'var(--chart-1)' }, { key: 'wait', label: t('queueWait'), color: 'var(--chart-3)' }]}
            label={t('queueLabel', { wait: queue.data?.totals.avg_wait_s ? fmt.duration(queue.data.totals.avg_wait_s) : '—' })}
            height={180}
            loading={queue.isPending}
            emptyText={t('queueEmpty')}
          />
        )}
        {reconcile.data?.unknown_vehicles?.length ? (
          <p className="mt-3 text-xs text-warning" data-testid="reconcile-unknown">{t('unknown', { plates: reconcile.data.unknown_vehicles.join(', ') })}</p>
        ) : null}
      </Section>
      {q.error && !q.data ? (
        <Card><CardContent><MonError error={q.error} onRetry={() => void q.refetch()} /></CardContent></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id ?? ''}
          label={t('title')}
          loading={q.isPending}
          urlKey="veh"
          csvName="vehicle-log"
          defaultSort="-entry"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[
            { columnId: 'status', label: tg('status'), options: [{ value: 'on_site', label: t('status.on_site') }, { value: 'exited', label: t('status.exited') }] },
            { columnId: 'erp', label: t('cols.erp'), options: (['expected', 'unexpected', 'unknown'] as const).map((v) => ({ value: v, label: t(`erp.${v}`) })) },
          ]}
        />
      )}
    </>
  );
}
