'use client';
/**
 * /weighbridge — weighbridge tickets reconciled against gate ANPR (BL-31): matched, plate mismatch, weighed twice
 * without leaving, or no vehicle seen at all.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Scale, TriangleAlert } from 'lucide-react';
import { listAll, get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { MonError, StatGrid, VerticalGate } from '@/features/monitor-shared/ui';

type Ticket = ResponseOf<'/weighbridge-tickets', 'get'>['items'][number];
type Row = Ticket & { site: string };
const MATCHES = ['matched', 'plate_mismatch', 'double_weigh', 'no_vehicle', 'unmatched'] as const;

export function WeighbridgeView() {
  const t = useTranslations('vehicleLog.weighbridge');
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <VerticalGate vertical="logistics">
        <Inner />
      </VerticalGate>
    </>
  );
}

function Inner() {
  const t = useTranslations('vehicleLog.weighbridge');
  const tg = useTranslations('monShared');
  const names = useNames();
  const fmt = useFmt();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const from = new Date(now - 7 * DAY).toISOString();
  const q = useQuery({ queryKey: ['weighbridge', from.slice(0, 13)], queryFn: () => listAll((cursor) => get('/weighbridge-tickets', { query: { from, cursor, limit: 200 } }), 5) });
  const rows: Row[] = useMemo(() => (q.data ?? []).map((w) => ({ ...w, site: names.site(w.site_id) })), [q.data, names]);
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('ticket_no', { id: 'ticket', cell: (c) => <span className="font-mono text-xs">{c.getValue()}</span> }),
      h.accessor('weighed_at', { id: 'when', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.dateTime(c.getValue())}</span> }),
      h.accessor('plate', {
        id: 'plate',
        cell: (c) => (c.row.original.vehicle_seen_id ? <Link className="font-mono hover:underline" href={`/vehicles/${c.row.original.vehicle_seen_id}`}>{c.getValue()}</Link> : <span className="font-mono">{c.getValue()}</span>),
      }),
      h.accessor('gross_kg', { id: 'gross', cell: (c) => fmt.num(c.getValue() ?? 0) }),
      h.accessor('tare_kg', { id: 'tare', cell: (c) => fmt.num(c.getValue() ?? 0) }),
      h.accessor('net_kg', { id: 'net', cell: (c) => <span className="font-medium">{fmt.num(c.getValue() ?? 0)}</span> }),
      h.accessor('match', {
        id: 'match',
        filterFn: 'inSet',
        cell: (c) => <Badge size="sm" tone={c.getValue() === 'matched' ? 'success' : c.getValue() === 'unmatched' ? 'neutral' : 'warning'}>{c.getValue() !== 'matched' ? <TriangleAlert aria-hidden /> : null}{t(`match.${c.getValue()}`)}</Badge>,
      }),
      h.accessor('source', { id: 'source', cell: (c) => t(`source.${c.getValue()}`) }),
      h.accessor('site', { id: 'site' }),
    ],
    [h, t, fmt],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    ticket: { label: t('cols.ticket'), pinned: true }, when: { label: tg('when'), csv: (r) => r.weighed_at }, plate: { label: t('cols.plate') }, gross: { label: t('cols.gross'), align: 'end' },
    tare: { label: t('cols.tare'), align: 'end' }, net: { label: t('cols.net'), align: 'end' }, match: { label: t('cols.match') }, source: { label: t('cols.source') }, site: { label: tg('site') },
  };
  const count = (m: string) => rows.filter((r) => r.match === m).length;
  return (
    <>
      <StatGrid label={t('summary')}>
        <Stat label={t('match.matched')} value={count('matched')} loading={q.isPending} icon={<Scale />} />
        <Stat label={t('match.plate_mismatch')} value={count('plate_mismatch')} loading={q.isPending} />
        <Stat label={t('match.double_weigh')} value={count('double_weigh')} loading={q.isPending} />
        <Stat label={t('match.no_vehicle')} value={count('no_vehicle')} loading={q.isPending} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('title')}
          loading={q.isPending}
          urlKey="wb"
          csvName="weighbridge"
          defaultSort="-when"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[{ columnId: 'match', label: t('cols.match'), options: MATCHES.map((m) => ({ value: m, label: t(`match.${m}`) })) }]}
        />
      )}
    </>
  );
}
