'use client';
/**
 * /clips — the clip library: every saved clip with status (processing / ready / partial / failed), retention
 * expiry (expiring soon highlighted), legal hold and SHA-256 for integrity. Bulk "add to evidence pack".
 * Processing clips poll until ready.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useNow, useTranslations } from 'next-intl';
import { Clapperboard, FolderLock, Hourglass, PackagePlus, Plus, TriangleAlert } from 'lucide-react';
import { useCameras, useNames } from '@/lib/api/hooks';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Combobox } from '@/components/ds/combobox';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { ClipDialog } from '@/features/live/camera-live';
import { useClips, type Clip } from '@/features/monitor-shared/api';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { MonError, StatGrid, gateHint, useWriteGate } from '@/features/monitor-shared/ui';
import { clipTone, CLIP_STATUSES } from './clip-meta';

type Row = Clip & { camera: string; site: string; expiringSoon: boolean };

export function ClipsView() {
  const t = useTranslations('clipLibrary');
  const tg = useTranslations('monShared');
  const router = useRouter();
  const names = useNames();
  const fmt = useFmt();
  const { can } = useMe();
  const gate = useWriteGate();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const q = useClips();
  const [pick, setPick] = useState(false);
  const [camera, setCamera] = useState<string | null>(null);
  const rows: Row[] = useMemo(
    () =>
      (q.data ?? []).filter((c) => !c.purged_at).map((c) => ({
        ...c,
        camera: names.camera(c.camera_id),
        site: names.site(c.site_id),
        expiringSoon: !c.legal_hold && Boolean(c.expires_at) && Date.parse(c.expires_at ?? '') - now < 3 * DAY,
      })),
    [q.data, names, now],
  );
  const h = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(
    () => [
      h.accessor('from_ts', {
        id: 'when',
        sortFn: 'datetime',
        cell: (c) => (
          <Link href={`/clips/${c.row.original.id}`} className="whitespace-nowrap font-medium tabular-nums hover:underline" data-testid="clip-link">
            {fmt.dateTime(c.getValue())}
          </Link>
        ),
      }),
      h.accessor('camera', { id: 'camera', cell: (c) => <span className="line-clamp-1">{c.getValue()}</span> }),
      h.accessor('site', { id: 'site', filterFn: 'inSet' }),
      h.accessor('duration_s', { id: 'duration', cell: (c) => fmt.duration(c.getValue()) }),
      h.accessor('status', {
        id: 'status',
        filterFn: 'inSet',
        cell: (c) => (
          <Badge size="sm" tone={clipTone(c.getValue())}>
            {c.getValue() === 'processing' || c.getValue() === 'queued' ? <Hourglass aria-hidden /> : null}
            {t(`status.${(c.getValue() ?? 'queued') as 'ready'}`)}
          </Badge>
        ),
      }),
      h.accessor('expires_at', {
        id: 'expires',
        sortFn: 'datetime',
        cell: (c) =>
          c.row.original.legal_hold ? (
            <Badge size="sm" tone="gold"><FolderLock aria-hidden />{tg('legalHold')}</Badge>
          ) : c.getValue() ? (
            <span className={c.row.original.expiringSoon ? 'inline-flex items-center gap-1 font-medium text-warning' : 'text-muted-foreground'}>
              {c.row.original.expiringSoon ? <TriangleAlert className="size-3.5" aria-hidden /> : null}
              {fmt.date(c.getValue())}
            </span>
          ) : (
            tg('noValue')
          ),
      }),
      h.accessor('reason', { id: 'reason', filterFn: 'inSet', cell: (c) => t(`reason.${(c.getValue() === 'event' ? 'event' : 'manual') as 'event'}`) }),
      h.accessor('size_bytes', { id: 'size', cell: (c) => fmt.bytes(c.getValue()) }),
      h.accessor('sha256', { id: 'sha', cell: (c) => (c.getValue() ? <code className="font-mono text-[11px] text-muted-foreground">{c.getValue()!.slice(0, 12)}…</code> : tg('noValue')) }),
    ],
    [h, fmt, t, tg],
  );
  const info: Record<string, GridColumnInfo<Row>> = {
    when: { label: tg('when'), pinned: true, csv: (r) => r.from_ts },
    camera: { label: tg('camera') },
    site: { label: tg('site') },
    duration: { label: tg('duration'), align: 'end', csv: (r) => r.duration_s },
    status: { label: tg('status'), csv: (r) => r.status },
    expires: { label: t('cols.expires'), csv: (r) => (r.legal_hold ? 'legal_hold' : r.expires_at) },
    reason: { label: t('cols.reason'), csv: (r) => r.reason },
    size: { label: tg('size'), align: 'end', csv: (r) => r.size_bytes },
    sha: { label: tg('sha'), csv: (r) => r.sha256 },
  };
  const sites = [...new Set(rows.map((r) => r.site))].sort();
  return (
    <>
      <PageHeader
        title={t('title')}
        description={t('description')}
        actions={
          can('clips:view') ? (
            <Button size="sm" onClick={() => setPick(true)} disabled={!gate.allowed} title={gateHint(tg, gate.reason)} data-testid="request-clip">
              <Plus aria-hidden /> {t('request')}
            </Button>
          ) : undefined
        }
      />
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.ready')} value={rows.filter((r) => r.status === 'ready').length} loading={q.isPending} icon={<Clapperboard />} />
        <Stat label={t('stats.processing')} value={rows.filter((r) => r.status === 'processing' || r.status === 'queued').length} loading={q.isPending} icon={<Hourglass />} />
        <Stat label={t('stats.expiring')} value={rows.filter((r) => r.expiringSoon).length} loading={q.isPending} icon={<TriangleAlert />} hint={t('stats.expiringHint')} />
        <Stat label={t('stats.hold')} value={rows.filter((r) => r.legal_hold).length} loading={q.isPending} icon={<FolderLock />} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id ?? ''}
          label={t('title')}
          loading={q.isPending}
          urlKey="clips"
          csvName="clips"
          defaultSort="-when"
          emptyTitle={t('empty')}
          emptyDescription={t('emptyHint')}
          facets={[
            { columnId: 'status', label: tg('status'), options: CLIP_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) })) },
            { columnId: 'site', label: tg('site'), options: sites.map((s) => ({ value: s, label: s })) },
            { columnId: 'reason', label: t('cols.reason'), options: [{ value: 'manual', label: t('reason.manual') }, { value: 'event', label: t('reason.event') }] },
          ]}
          bulkActions={
            can('evidence:export')
              ? (sel, clear) => (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!sel.some((r) => r.status === 'ready' || r.status === 'partial')}
                    onClick={() => {
                      const ids = sel.filter((r) => r.status === 'ready' || r.status === 'partial').map((r) => r.id);
                      clear();
                      router.push(`/evidence/new?clips=${ids.join(',')}`);
                    }}
                  >
                    <PackagePlus aria-hidden /> {t('toPack', { count: sel.length })}
                  </Button>
                )
              : undefined
          }
        />
      )}
      {pick ? <PickCamera onClose={() => setPick(false)} onPick={(id) => { setPick(false); setCamera(id); }} /> : null}
      {camera ? <ClipDialog cameraId={camera} defaultEnd={now} onClose={() => setCamera(null)} /> : null}
    </>
  );
}

function PickCamera({ onClose, onPick }: { onClose: () => void; onPick: (id: string) => void }) {
  const t = useTranslations('clipLibrary');
  const tg = useTranslations('monShared');
  const names = useNames();
  const cams = useCameras();
  const [v, setV] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('pickTitle')} description={t('pickHint')} />
        <Combobox
          label={tg('camera')}
          value={v}
          onValueChange={setV}
          options={(cams.data ?? []).map((c) => ({ value: c.id ?? '', label: c.name ?? '', description: names.site(c.site_id) }))}
          placeholder={t('pickCamera')}
          searchPlaceholder={t('searchCamera')}
          emptyText={t('noCamera')}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{tg('cancel')}</Button>
          <Button disabled={!v} onClick={() => onPick(v)}>{t('next')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
