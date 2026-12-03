'use client';
/**
 * /playback — recorded playback by time: camera + day, the recording timeline with gaps (offline / paused /
 * overwritten by retention) and events, a player for the chosen moment, and "save as clip".
 * Deep-linkable: ?camera=<id>&at=<iso>.
 */
import { useMemo, useState } from 'react';
import { parseAsString, useQueryStates } from 'nuqs';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight, Clapperboard, History, Scissors } from 'lucide-react';
import { ApiError } from '@/lib/api/client';
import { useCameras, useNames } from '@/lib/api/hooks';
import { isMockMode } from '@/lib/env';
import { usePlayback, useRecordings } from '@/lib/api/platform';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { Combobox } from '@/components/ds/combobox';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { EmptyState } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { sceneKind } from '@/components/wm/sim-scene';
import { VideoPlayer } from '@/components/wm/video-player';
import { MonError } from '@/features/monitor-shared/ui';
import { DAY, MINUTE, isPlayableStream, istMidnight } from '@/features/monitor-shared/format';
import { RecordingTimeline } from './recording-timeline';
import { ClipDialog } from './camera-live';

const WINDOW = 10 * MINUTE;
const dayInput = (ms: number) => new Date(ms + 330 * MINUTE).toISOString().slice(0, 10);

export function PlaybackView() {
  const t = useTranslations('monPlayback');
  const f = useFormatter();
  const { can } = useMe();
  const names = useNames();
  const cams = useCameras();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const [q, setQ] = useQueryStates({ camera: parseAsString.withDefault(''), at: parseAsString.withDefault('') }, { history: 'replace', clearOnDefault: true });
  const atMs = q.at ? Date.parse(q.at) : NaN;
  const day = Number.isFinite(atMs) ? istMidnight(atMs) : istMidnight(now);
  const camera = (cams.data ?? []).find((c) => c.id === q.camera);
  const rec = useRecordings(q.camera, { from: new Date(day).toISOString(), to: new Date(Math.min(day + DAY, now)).toISOString() }, Boolean(q.camera));
  const playback = usePlayback();
  const [play, setPlay] = useState<{ url: string | null; from: number; gaps: number; coverage: number } | null>(null);
  const [clip, setClip] = useState(false);

  const seek = (ms: number) => {
    if (!q.camera) return;
    const from = Math.max(day, Math.min(ms, now - WINDOW));
    void setQ({ at: new Date(ms).toISOString() });
    playback.mutate(
      { cameraId: q.camera, body: { from: new Date(from).toISOString(), to: new Date(from + WINDOW).toISOString(), format: 'hls', quality: 'main' } },
      {
        onSuccess: (p) => setPlay({ url: isPlayableStream(p.url) ? p.url : null, from, gaps: p.gaps.length, coverage: p.coverage_ratio }),
        onError: (e) => {
          setPlay(null);
          toast.error(e instanceof ApiError && e.status === 404 ? t('noFootage') : e instanceof ApiError && e.status === 422 ? t('tooLong') : t('failed'));
        },
      },
    );
  };
  const options = useMemo(() => (cams.data ?? []).map((c) => ({ value: c.id ?? '', label: c.name ?? '', description: names.site(c.site_id) })), [cams.data, names]);

  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-3">
        <div className="grid min-w-56 flex-1 gap-1.5 sm:max-w-80">
          <span className="text-xs font-medium" aria-hidden>{t('camera')}</span>
          <Combobox label={t('camera')} value={q.camera} onValueChange={(v: string) => { setPlay(null); void setQ({ camera: v, at: null }); }} options={options} placeholder={t('pickCamera')} searchPlaceholder={t('searchCamera')} emptyText={t('noCamera')} />
        </div>
        <div className="flex items-end gap-1">
          <IconButton label={t('prevDay')} variant="outline" size="sm" onClick={() => { setPlay(null); void setQ({ at: new Date(day - DAY + 12 * 3_600_000).toISOString() }); }}>
            <ChevronLeft />
          </IconButton>
          <div className="grid gap-1.5">
            <label htmlFor="pb-day" className="text-xs font-medium">{t('day')}</label>
            <Input id="pb-day" type="date" className="h-8 w-40" value={dayInput(day)} max={dayInput(now)} onChange={(e) => { const ms = Date.parse(`${e.target.value}T12:00:00+05:30`); if (Number.isFinite(ms)) { setPlay(null); void setQ({ at: new Date(ms).toISOString() }); } }} />
          </div>
          <IconButton label={t('nextDay')} variant="outline" size="sm" disabled={day + DAY > now} onClick={() => { setPlay(null); void setQ({ at: new Date(day + DAY + 12 * 3_600_000).toISOString() }); }}>
            <ChevronRight />
          </IconButton>
        </div>
        {play && camera && (can('clips:view') || can('evidence:export')) ? (
          <Button size="sm" variant="secondary" className="ms-auto" onClick={() => setClip(true)}>
            <Scissors aria-hidden /> {t('saveClip')}
          </Button>
        ) : null}
      </Card>
      {!q.camera ? (
        <Card>
          <EmptyState icon={<History />} title={t('emptyTitle')} description={t('emptyHint')} />
        </Card>
      ) : (
        <div className="grid gap-4">
          <Card className="overflow-hidden">
            <div className="p-2 pb-0">
              {play ? (
                <VideoPlayer
                  key={play.from}
                  src={play.url}
                  simulate={!play.url && isMockMode ? { kind: sceneKind(camera?.kind), seed: `${q.camera}${play.from}`, duration: WINDOW / 1000 } : undefined}
                  label={t('playerLabel', { camera: camera?.name ?? '' })}
                  osd={{ title: camera?.name ?? '', subtitle: names.site(camera?.site_id), clock: (s) => `${f.dateTime(new Date(play.from + s * 1000), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })} IST` }}
                  badges={!play.url ? <Badge tone="gold" size="sm"><Clapperboard aria-hidden />{t('demo')}</Badge> : undefined}
                />
              ) : (
                <div className="grid aspect-video place-items-center rounded-xl bg-video px-6 text-center text-sm text-white/70">{playback.isPending ? t('loading') : t('pick')}</div>
              )}
            </div>
            <p className="px-3 py-2 text-xs text-muted-foreground" role="status">
              {play ? t('playing', { time: f.dateTime(new Date(play.from), { hour: '2-digit', minute: '2-digit', hour12: false }), pct: Math.round(play.coverage * 100), gaps: play.gaps }) : t('hint')}
            </p>
          </Card>
          <Card>
            <CardHeader title={t('timelineTitle', { day: f.dateTime(new Date(day + 12 * 3_600_000), { weekday: 'long', day: 'numeric', month: 'long' }) })} />
            <CardContent>
              {rec.error ? (
                <MonError compact error={rec.error} onRetry={() => void rec.refetch()} />
              ) : (
                <RecordingTimeline from={day} to={day + DAY} data={rec.data} cursor={Number.isFinite(atMs) ? atMs : null} onSeek={seek} label={t('slider')} loading={rec.isPending} />
              )}
              {rec.data?.earliest_available_at && day < Date.parse(rec.data.earliest_available_at) ? <p className="mt-2 text-xs text-warning">{t('beforeRetention', { days: rec.data.retention_days })}</p> : null}
              {(rec.data?.events.length ?? 0) > 0 ? (
                <div className="mt-3">
                  <p className="eyebrow mb-1.5">{t('events')}</p>
                  <ul className="flex flex-wrap gap-1.5">
                    {rec.data!.events.slice(0, 24).map((e) => (
                      <li key={e.id}>
                        <Button size="xs" variant="outline" onClick={() => seek(Date.parse(e.at) - 10_000)}>
                          {f.dateTime(new Date(e.at), { hour: '2-digit', minute: '2-digit', hour12: false })}
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      )}
      {clip && play && q.camera ? <ClipDialog cameraId={q.camera} defaultEnd={play.from + 60_000} onClose={() => setClip(false)} /> : null}
    </>
  );
}
