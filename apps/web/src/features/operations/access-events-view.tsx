'use client';
/**
 * /access-events — BL-41 access control, biometric punches and alarm-panel events next to the camera that saw them:
 * door forced / held open, arm / disarm, punches. No connector yet → setup CTA.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { DoorOpen, Fingerprint, PlugZap, ShieldAlert, Siren } from 'lucide-react';
import { get, listAll } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { MonError, StatGrid } from '@/features/monitor-shared/ui';

type Ev = ResponseOf<'/access-events', 'get'>['items'][number] & { site: string; camera: string };
const KINDS = ['door_open', 'door_forced', 'door_held', 'punch', 'arm', 'disarm', 'alarm'] as const;
const SOURCES = ['access_control', 'biometric', 'alarm_panel'] as const;
const kindTone = (k: string) => (k === 'door_forced' || k === 'alarm' ? 'danger' : k === 'door_held' ? 'warning' : k === 'arm' ? 'success' : 'neutral');

export function AccessEventsView() {
  const t = useTranslations('ops.access');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const from = new Date(now - 7 * DAY).toISOString().slice(0, 13);
  const q = useQuery({ queryKey: ['access-events', from], queryFn: () => listAll((cursor) => get('/access-events', { query: { from: `${from}:00:00Z`, cursor, limit: 200 } }), 5) });
  const rows: Ev[] = useMemo(() => (q.data ?? []).map((e) => ({ ...e, site: names.site(e.site_id), camera: names.camera(e.camera_id) })), [q.data, names]);
  const h = useMemo(() => gridColumnHelper<Ev>(), []);
  const columns = useMemo(
    () => [
      h.accessor('at', { id: 'when', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.dateTime(c.getValue())}</span> }),
      h.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={kindTone(c.getValue())}>{t(`kind.${c.getValue()}`)}</Badge> }),
      h.accessor((r) => r.door ?? '', { id: 'door' }),
      h.accessor((r) => r.person_ref ?? '', { id: 'person', cell: (c) => (c.getValue() ? <span className="font-mono text-xs">{c.getValue() as string}</span> : <span className="text-faint">{tg('noValue')}</span>) }),
      h.accessor('source', { id: 'source', filterFn: 'inSet', cell: (c) => <span>{t(`source.${c.getValue()}`)} <span className="text-xs text-faint">· {c.row.original.vendor}</span></span> }),
      h.accessor('camera', { id: 'camera' }),
      h.accessor('site', { id: 'site' }),
      h.display({
        id: 'proof',
        cell: (c) => {
          const e = c.row.original;
          if (e.clip_id) return <Link className="text-primary hover:underline" href={`/clips/${e.clip_id}`}>{t('clip')}</Link>;
          if (e.alert_id) return <Link className="text-primary hover:underline" href={`/alerts/${e.alert_id}`}>{t('alert')}</Link>;
          if (e.camera_id) return <Link className="text-primary hover:underline" href={`/playback?camera=${e.camera_id}&at=${encodeURIComponent(e.at)}`}>{t('recorder')}</Link>;
          return null;
        },
      }),
    ],
    [h, fmt, t, tg],
  );
  const info: Record<string, GridColumnInfo<Ev>> = {
    when: { label: tg('when'), pinned: true, csv: (r) => r.at }, kind: { label: t('cols.kind') }, door: { label: t('cols.door') }, person: { label: t('cols.person') }, source: { label: t('cols.source') },
    camera: { label: tg('camera') }, site: { label: tg('site') }, proof: { label: t('cols.proof') },
  };
  const count = (k: string) => rows.filter((r) => r.kind === k).length;
  const notConnected = q.isSuccess && rows.length === 0;
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : notConnected ? (
        <Card>
          <EmptyState icon={<PlugZap />} title={t('noConnector')} description={t('noConnectorHint')} action={<Link href="/integrations" className="text-sm font-medium text-primary hover:underline">{t('connect')}</Link>} />
        </Card>
      ) : (
        <>
          <StatGrid label={t('summary')}>
            <Stat label={t('kind.door_forced')} value={count('door_forced')} loading={q.isPending} icon={<ShieldAlert />} />
            <Stat label={t('kind.door_held')} value={count('door_held')} loading={q.isPending} icon={<DoorOpen />} />
            <Stat label={t('kind.alarm')} value={count('alarm')} loading={q.isPending} icon={<Siren />} />
            <Stat label={t('kind.punch')} value={count('punch')} loading={q.isPending} icon={<Fingerprint />} />
          </StatGrid>
          <DataGrid
            data={rows}
            columns={columns}
            info={info}
            getRowId={(r) => r.id}
            label={t('title')}
            loading={q.isPending}
            urlKey="acc"
            csvName="access-events"
            defaultSort="-when"
            emptyTitle={t('empty')}
            facets={[
              { columnId: 'kind', label: t('cols.kind'), options: KINDS.map((k) => ({ value: k, label: t(`kind.${k}`) })) },
              { columnId: 'source', label: t('cols.source'), options: SOURCES.map((k) => ({ value: k, label: t(`source.${k}`) })) },
            ]}
          />
          <p className="mt-3 text-xs text-muted-foreground">{t('rulesNote')}</p>
        </>
      )}
    </>
  );
}
