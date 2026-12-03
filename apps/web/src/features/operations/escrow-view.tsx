'use client';
/**
 * /escrow — BL-01 evidence escrow: while armed, keyframes and critical-alert clips are copied off-site into
 * object-locked storage, so footage survives if the recorder is smashed or carried away. Per-site health,
 * monthly bandwidth cost, and every escrowed object with its SHA-256 and lock expiry.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { CloudUpload, HardDrive, Lock, ShieldAlert, Wifi, WifiOff } from 'lucide-react';
import { get, listAll } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent } from '@/components/ds/card';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Stat } from '@/components/ds/stat';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { HashChip, ListSkeleton, MonError, StatGrid } from '@/features/monitor-shared/ui';

type SiteEscrow = ResponseOf<'/escrow', 'get'>['items'][number];
type Obj = ResponseOf<'/escrow/objects', 'get'>['items'][number] & { camera: string; site: string };
const TRIGGERS = ['critical_alert', 'armed_buffer', 'recorder_offline'] as const;
const statusTone = { ok: 'success', degraded: 'warning', recorder_offline: 'danger', disabled: 'neutral' } as const;

export function EscrowView() {
  const t = useTranslations('ops.escrow');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const locale = useLocale();
  const names = useNames();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const status = useQuery({ queryKey: ['escrow', 'status'], queryFn: () => get('/escrow'), refetchInterval: 60_000 });
  const from = new Date(now - 7 * DAY).toISOString().slice(0, 13);
  const objects = useQuery({ queryKey: ['escrow', 'objects', from], queryFn: () => listAll((cursor) => get('/escrow/objects', { query: { from: `${from}:00:00Z`, cursor, limit: 200 } }), 5) });
  const sites = status.data?.items ?? [];
  const offline = sites.filter((s) => s.status === 'recorder_offline' && s.armed);
  const rows: Obj[] = useMemo(() => (objects.data ?? []).map((o) => ({ ...o, camera: names.camera(o.camera_id), site: names.site(o.site_id) })), [objects.data, names]);
  const h = useMemo(() => gridColumnHelper<Obj>(), []);
  const columns = useMemo(
    () => [
      h.accessor('created_at', { id: 'when', sortFn: 'datetime', cell: (c) => <span className="tabular-nums">{fmt.dateTime(c.getValue())}</span> }),
      h.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => t(`kind.${c.getValue()}`) }),
      h.accessor('trigger', { id: 'trigger', filterFn: 'inSet', cell: (c) => <Badge size="sm" tone={c.getValue() === 'recorder_offline' ? 'danger' : c.getValue() === 'critical_alert' ? 'warning' : 'neutral'}>{t(`trigger.${c.getValue()}`)}</Badge> }),
      h.accessor('camera', { id: 'camera' }),
      h.accessor('site', { id: 'site' }),
      h.accessor('bytes', { id: 'size', cell: (c) => fmt.bytes(c.getValue()) }),
      h.accessor('sha256', { id: 'sha', enableSorting: false, cell: (c) => <HashChip value={c.getValue()} className="w-40" /> }),
      h.accessor('object_lock_until', { id: 'lock', sortFn: 'datetime', cell: (c) => <span className="inline-flex items-center gap-1 tabular-nums"><Lock className="size-3 text-faint" aria-hidden />{fmt.date(c.getValue())}</span> }),
      h.display({
        id: 'link',
        cell: (c) => {
          const o = c.row.original;
          if (o.incident_id) return <Link className="text-primary hover:underline" href={`/incidents/${o.incident_id}`}>{t('case')}</Link>;
          if (o.alert_id) return <Link className="text-primary hover:underline" href={`/alerts/${o.alert_id}`}>{t('alert')}</Link>;
          return null;
        },
      }),
    ],
    [h, fmt, t],
  );
  const info: Record<string, GridColumnInfo<Obj>> = {
    when: { label: tg('when'), pinned: true, csv: (r) => r.created_at }, kind: { label: t('cols.kind') }, trigger: { label: t('cols.trigger') }, camera: { label: tg('camera') }, site: { label: tg('site') },
    size: { label: tg('size'), align: 'end', csv: (r) => r.bytes }, sha: { label: tg('sha'), csv: (r) => r.sha256 }, lock: { label: t('cols.lock'), csv: (r) => r.object_lock_until }, link: { label: t('cols.link') },
  };
  const totalCost = sites.reduce((s, x) => s + x.cost_month_paise, 0);
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      {offline.map((s) => (
        <div key={s.site_id} role="alert" className="mb-3 flex items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
          <div>
            <p className="font-semibold text-destructive">{t('offlineTitle', { site: s.site_name })}</p>
            <p className="text-muted-foreground">{t('offlineBody', { when: fmt.dateTime(s.last_keyframe_at) })}</p>
          </div>
        </div>
      ))}
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.objects')} value={fmt.num(sites.reduce((s, x) => s + x.objects_24h, 0))} loading={status.isPending} icon={<CloudUpload />} hint={t('stats.objectsHint')} />
        <Stat label={t('stats.cameras')} value={`${sites.reduce((s, x) => s + x.cameras_escrowed, 0)}/${sites.reduce((s, x) => s + x.cameras_total, 0)}`} loading={status.isPending} icon={<HardDrive />} />
        <Stat label={t('stats.data')} value={fmt.bytes(sites.reduce((s, x) => s + x.bytes_month, 0))} loading={status.isPending} />
        <Stat label={t('stats.cost')} value={fmt.inr(totalCost, locale)} loading={status.isPending} hint={t('stats.costHint')} />
      </StatGrid>
      {status.error && !status.data ? (
        <Card className="mb-4"><MonError error={status.error} onRetry={() => void status.refetch()} /></Card>
      ) : status.isPending ? (
        <Card className="mb-4"><ListSkeleton rows={3} header={false} /></Card>
      ) : (
        <ul className="mb-4 grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-label={t('sites')}>
          {sites.map((s) => <SiteCard key={s.site_id} s={s} />)}
        </ul>
      )}
      <h2 className="mb-2 text-sm font-semibold">{t('objects')}</h2>
      {objects.error && !objects.data ? (
        <Card><MonError error={objects.error} onRetry={() => void objects.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={t('objects')}
          loading={objects.isPending}
          urlKey="esc"
          csvName="escrow-objects"
          defaultSort="-when"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[
            { columnId: 'trigger', label: t('cols.trigger'), options: TRIGGERS.map((x) => ({ value: x, label: t(`trigger.${x}`) })) },
            { columnId: 'kind', label: t('cols.kind'), options: (['clip', 'keyframe'] as const).map((x) => ({ value: x, label: t(`kind.${x}`) })) },
          ]}
        />
      )}
    </>
  );
}

function SiteCard({ s }: { s: SiteEscrow }) {
  const t = useTranslations('ops.escrow');
  const fmt = useFmt();
  const locale = useLocale();
  return (
    <li>
      <Card className="h-full">
        <CardContent className="grid gap-3 pt-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="truncate font-semibold">{s.site_name}</p>
              <p className="flex items-center gap-1 text-xs text-muted-foreground">
                {s.recorder_online ? <Wifi className="size-3 text-success" aria-hidden /> : <WifiOff className="size-3 text-destructive" aria-hidden />}
                {s.recorder_online ? t('recorderOnline') : t('recorderOffline')} · {s.armed ? t('armed') : t('disarmed')}
              </p>
            </div>
            <Badge size="sm" tone={statusTone[s.status]}>{s.status === 'recorder_offline' ? <ShieldAlert aria-hidden /> : null}{t(`status.${s.status}`)}</Badge>
          </div>
          {s.status === 'disabled' ? (
            <p className="text-sm text-muted-foreground">{t('disabledHint')}</p>
          ) : (
            <>
              <Progress value={s.cameras_escrowed} max={Math.max(1, s.cameras_total)} label={t('coverage', { n: s.cameras_escrowed, total: s.cameras_total })} size="sm" tone={s.cameras_escrowed === s.cameras_total ? 'success' : 'warning'} />
              <dl className="grid grid-cols-3 gap-2 text-xs">
                <div><dt className="text-muted-foreground">{t('buffer')}</dt><dd className="font-medium tabular-nums">{t('hours', { n: s.buffer_hours })}</dd></div>
                <div><dt className="text-muted-foreground">{t('thisMonth')}</dt><dd className="font-medium tabular-nums">{fmt.bytes(s.bytes_month)}</dd></div>
                <div><dt className="text-muted-foreground">{t('cost')}</dt><dd className="font-medium tabular-nums">{fmt.inr(s.cost_month_paise, locale)}</dd></div>
              </dl>
              <p className="text-2xs text-faint">{t('lastKeyframe', { when: fmt.dateTime(s.last_keyframe_at) })}</p>
            </>
          )}
        </CardContent>
      </Card>
    </li>
  );
}
