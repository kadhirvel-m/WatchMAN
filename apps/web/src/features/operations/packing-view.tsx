'use client';
/**
 * /packing — BL-25 packing-station video: every scanned order gets a clip of the packing table from just before to
 * just after the scan, so a "box arrived empty" marketplace claim can be answered in seconds. Search by order ID.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { Barcode, Package, ScanLine, Search } from 'lucide-react';
import { get, listAll } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { Badge, StatusDot } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { MonError, StatGrid } from '@/features/monitor-shared/ui';

type PackClip = ResponseOf<'/packing-clips', 'get'>['items'][number];
const tone = { ready: 'success', pending: 'info', expired: 'neutral' } as const;

export function PackingView() {
  const t = useTranslations('ops.packing');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const [text, setText] = useState('');
  const [order, setOrder] = useState('');
  const from = new Date(now - 30 * DAY).toISOString().slice(0, 10);
  const stations = useQuery({ queryKey: ['packing-stations'], queryFn: () => get('/packing-stations') });
  const q = useQuery({
    queryKey: ['packing-clips', from, order],
    queryFn: () => listAll((cursor) => get('/packing-clips', { query: { ...(order ? { order_id: order } : { from: `${from}T00:00:00Z` }), cursor, limit: 200 } }), 5),
    refetchInterval: (query) => ((query.state.data ?? []).some((c) => c.status === 'pending') ? 5000 : false),
  });
  const rows = q.data ?? [];
  const h = useMemo(() => gridColumnHelper<PackClip>(), []);
  const columns = useMemo(
    () => [
      h.accessor('order_id', { id: 'order', cell: (c) => <span className="font-mono text-sm font-medium">{c.getValue()}</span> }),
      h.accessor('scanned_at', { id: 'scanned', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.dateTime(c.getValue())}</span> }),
      h.accessor('station_name', { id: 'station', filterFn: 'inSet' }),
      h.accessor((r) => (Date.parse(r.clip_to) - Date.parse(r.clip_from)) / 1000, { id: 'length', cell: (c) => fmt.duration(c.getValue() as number) }),
      h.accessor('source', { id: 'source', cell: (c) => t(`source.${c.getValue()}`) }),
      h.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={tone[c.getValue()]}>{t(`status.${c.getValue()}`)}</Badge> }),
      h.display({
        id: 'open',
        cell: (c) => {
          const r = c.row.original;
          if (r.clip_id) return <Link className="font-medium text-primary hover:underline" href={`/clips/${r.clip_id}`}>{t('watch')}</Link>;
          if (r.status === 'expired') return <span className="text-xs text-faint">{t('expiredHint')}</span>;
          return <Link className="text-primary hover:underline" href={`/playback?camera=${r.camera_id}&at=${encodeURIComponent(r.clip_from)}`}>{t('recorder')}</Link>;
        },
      }),
    ],
    [h, fmt, t],
  );
  const info: Record<string, GridColumnInfo<PackClip>> = {
    order: { label: t('cols.order'), pinned: true }, scanned: { label: t('cols.scanned'), csv: (r) => r.scanned_at }, station: { label: t('cols.station') }, length: { label: tg('duration'), align: 'end' },
    source: { label: t('cols.source') }, status: { label: tg('status') }, open: { label: t('cols.clip'), csv: (r) => r.clip_id ?? '' },
  };
  const st = stations.data?.stations ?? [];
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-4">
        <CardContent className="pt-4">
          <form
            className="flex flex-wrap items-end gap-2"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              setOrder(text.trim().toUpperCase());
            }}
          >
            <label className="grid min-w-0 flex-1 gap-1 text-sm font-medium" htmlFor="pk-order">
              {t('find')}
              <div className="relative">
                <Barcode className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
                <Input id="pk-order" value={text} onChange={(e) => setText(e.target.value)} placeholder={t('placeholder')} className="ps-9 font-mono" autoComplete="off" />
              </div>
            </label>
            <Button type="submit"><Search aria-hidden />{tg('search')}</Button>
            {order ? <Button type="button" variant="ghost" onClick={() => { setOrder(''); setText(''); }}>{tg('clear')}</Button> : null}
          </form>
          <p className="mt-2 text-xs text-muted-foreground">{t('findHint')}</p>
        </CardContent>
      </Card>
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.orders')} value={rows.length} loading={q.isPending} icon={<Package />} hint={order ? t('stats.forOrder', { order }) : t('stats.last30')} />
        <Stat label={t('stats.ready')} value={rows.filter((r) => r.status === 'ready').length} loading={q.isPending} />
        <Stat label={t('stats.stations')} value={st.length} loading={stations.isPending} icon={<ScanLine />} />
        <Stat label={t('stats.scanners')} value={`${st.filter((s) => s.scanner_agent_status === 'online').length}/${st.length}`} loading={stations.isPending} hint={t('stats.scannersHint')} />
      </StatGrid>
      {st.length ? (
        <ul className="mb-4 flex flex-wrap gap-2" aria-label={t('stations')}>
          {st.map((s) => (
            <li key={s.id} className="inline-flex items-center gap-2 rounded-full border border-border px-3 py-1 text-xs">
              <StatusDot tone={s.scanner_agent_status === 'online' ? 'online' : s.scanner_agent_status === 'offline' ? 'offline' : 'idle'} label={t(`scanner.${s.scanner_agent_status}`)} />
              <span className="font-medium">{s.name}</span>
              <span className="text-muted-foreground">{t('window', { pre: s.pre_s, post: s.post_s })}</span>
            </li>
          ))}
        </ul>
      ) : null}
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
          urlKey="pk"
          csvName="packing-clips"
          defaultSort="-scanned"
          emptyTitle={order ? t('noOrder', { order }) : t('empty')}
          emptyDescription={order ? t('noOrderHint') : t('emptyHint')}
          facets={[
            { columnId: 'status', label: tg('status'), options: (['ready', 'pending', 'expired'] as const).map((s) => ({ value: s, label: t(`status.${s}`) })) },
            { columnId: 'station', label: t('cols.station'), options: st.map((s) => ({ value: s.name, label: s.name })) },
          ]}
        />
      )}
    </>
  );
}
