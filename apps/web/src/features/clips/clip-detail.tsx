'use client';
/**
 * /clips/[id] — play one clip from a short-lived signed URL (refreshed before it expires, so a long viewing never
 * breaks), its integrity hash, retention / legal hold, and actions: download (needs evidence export), add to an
 * evidence pack, open the recorder at that moment.
 */
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Clapperboard, Download, FolderLock, History, PackagePlus, TriangleAlert } from 'lucide-react';
import { ApiError, get } from '@/lib/api/client';
import { useCameras, useNames } from '@/lib/api/hooks';
import { isMockMode } from '@/lib/env';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { useCrumb } from '@/components/shell/shell-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { sceneKind } from '@/components/wm/sim-scene';
import { VideoPlayer } from '@/components/wm/video-player';
import { useClip } from '@/features/monitor-shared/api';
import { isPlayableStream, safeMediaUrl, useFmt } from '@/features/monitor-shared/format';
import { BackLink, DetailSkeleton, HashChip, KeyValues, MonError, Section, useMemberNames } from '@/features/monitor-shared/ui';
import { clipTone } from './clip-meta';

export function ClipDetail({ id }: { id: string }) {
  const t = useTranslations('clipLibrary');
  const td = useTranslations('clipLibrary.detail');
  const tg = useTranslations('monShared');
  const names = useNames();
  const who = useMemberNames();
  const fmt = useFmt();
  const cams = useCameras();
  const { can } = useMe();
  const q = useClip(id);
  const c = q.data;
  useCrumb(c ? `${names.camera(c.camera_id)} · ${fmt.time(c.from_ts)}` : undefined);
  const url = useQuery({
    queryKey: ['clips', 'url', id],
    queryFn: () => get('/clips/{id}/url', { params: { id } }),
    enabled: c?.status === 'ready' || c?.status === 'partial',
    retry: false,
    // refresh the signed URL 30 s before it expires so playback never hits a dead link
    refetchInterval: (query) => {
      const exp = Date.parse(query.state.data?.expires_at ?? '');
      return Number.isFinite(exp) ? Math.max(15_000, exp - Date.now() - 30_000) : false;
    },
  });
  if (q.isPending) return <DetailSkeleton />;
  if (q.error || !c) {
    return (
      <>
        <BackLink href="/clips" label={td('back')} />
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      </>
    );
  }
  const camera = (cams.data ?? []).find((x) => x.id === c.camera_id);
  const src = url.data && isPlayableStream(url.data.url) ? url.data.url : url.data ? safeMediaUrl(url.data.url, false) : null;
  const notInBuffer = url.error instanceof ApiError && url.error.status === 404;
  const startMs = Date.parse(c.from_ts ?? '');
  const ready = c.status === 'ready' || c.status === 'partial';
  return (
    <>
      <BackLink href="/clips" label={td('back')} />
      <PageHeader
        title={td('title', { camera: names.camera(c.camera_id) })}
        description={`${names.site(c.site_id)} · ${fmt.dateTime(c.from_ts)} → ${fmt.time(c.to_ts)} · ${fmt.duration(c.duration_s)}`}
        meta={
          <span className="flex flex-wrap gap-1.5">
            <Badge tone={clipTone(c.status)}>{t(`status.${(c.status ?? 'queued') as 'ready'}`)}</Badge>
            {c.legal_hold ? <Badge tone="gold"><FolderLock aria-hidden />{tg('legalHold')}</Badge> : null}
          </span>
        }
        actions={
          <>
            {c.camera_id && Number.isFinite(startMs) ? (
              <Button asChild size="sm" variant="outline">
                <Link href={`/playback?camera=${c.camera_id}&at=${encodeURIComponent(c.from_ts ?? '')}`}><History aria-hidden /> {td('recorder')}</Link>
              </Button>
            ) : null}
            {can('evidence:export') && ready ? (
              <Button asChild size="sm" variant="secondary">
                <Link href={`/evidence/new?clips=${c.id}`}><PackagePlus aria-hidden /> {td('toPack')}</Link>
              </Button>
            ) : null}
            {can('evidence:export') && src ? (
              <Button asChild size="sm" variant="outline">
                <a href={src} download={`clip-${c.id}.mp4`} data-testid="clip-download"><Download aria-hidden /> {tg('download')}</a>
              </Button>
            ) : null}
          </>
        }
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="overflow-hidden p-2">
          {ready ? (
            <VideoPlayer
              src={src}
              simulate={!src && isMockMode ? { kind: sceneKind(camera?.kind), seed: c.id ?? '', duration: c.duration_s ?? 30 } : undefined}
              label={td('playerLabel', { camera: names.camera(c.camera_id) })}
              osd={{ title: names.camera(c.camera_id), subtitle: names.site(c.site_id), clock: (s) => fmt.dateTime(new Date(startMs + s * 1000).toISOString()) }}
              badges={!src ? <Badge tone="gold" size="sm"><Clapperboard aria-hidden />{tg('demoData')}</Badge> : undefined}
            />
          ) : (
            <div className="grid aspect-video place-items-center rounded-xl bg-video px-6 text-center text-sm text-white/70" role="status">
              {c.status === 'failed' ? td('failed', { error: c.error ?? '' }) : td('processing')}
            </div>
          )}
          <p className="px-1 pt-2 text-xs text-muted-foreground" role="status">
            {notInBuffer ? td('notInBuffer') : c.status === 'partial' ? (
              <span className="inline-flex items-center gap-1 text-warning"><TriangleAlert className="size-3.5" aria-hidden />{td('partial')}</span>
            ) : url.data ? td('signed', { time: fmt.time(url.data.expires_at) }) : null}
          </p>
        </Card>
        <div className="grid content-start gap-4">
          <Section title={td('integrity')} description={td('integrityHint')}>
            <KeyValues
              items={[
                { label: tg('sha'), value: <HashChip value={c.sha256} /> },
                { label: tg('size'), value: fmt.bytes(c.size_bytes) },
                { label: td('quality'), value: c.quality ?? tg('noValue') },
              ]}
            />
          </Section>
          <Section title={td('facts')}>
            <KeyValues
              items={[
                { label: t('cols.reason'), value: t(`reason.${(c.reason === 'event' ? 'event' : 'manual') as 'event'}`) },
                { label: td('requestedBy'), value: who(c.requested_by) },
                { label: tg('created'), value: <Time value={c.created_at} /> },
                { label: td('readyAt'), value: c.ready_at ? <Time value={c.ready_at} /> : tg('noValue') },
                { label: t('cols.expires'), value: c.legal_hold ? td('keptHold') : c.expires_at ? <Time value={c.expires_at} mode="date" /> : tg('noValue') },
                { label: td('event'), value: c.event_id ? <Link className="hover:underline" href={`/events/${c.event_id}`}>{td('openEvent')}</Link> : tg('noValue') },
              ]}
            />
          </Section>
        </div>
      </div>
    </>
  );
}
