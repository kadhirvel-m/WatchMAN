'use client';
/**
 * When an alert has no stored clip (V10), look for the moment on the recorder itself (GET /cameras/{id}/recordings)
 * and offer to play it back (POST /cameras/{id}/playback), or to watch the camera live. Gaps (offline / retention)
 * are explained instead of failing silently.
 */
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { History, Radio } from 'lucide-react';
import { useMe } from '@/components/common/me-context';
import { Button } from '@/components/ds/button';
import { useErrorMessage } from '@/components/ds/states';
import { toast } from '@/components/ds/toast';
import { usePlayback, useRecordings } from '@/lib/api/platform';
import { isPlayableStream } from '@/features/monitor-shared/format';

export function RecorderFallback({ cameraId, from, to, onPlay }: { cameraId: string; from: number; to: number; onPlay: (src: string | null) => void }) {
  const t = useTranslations('monShared.recorder');
  const { can } = useMe();
  const errMsg = useErrorMessage();
  const ok = Number.isFinite(from) && Number.isFinite(to);
  const rec = useRecordings(cameraId, { from: ok ? new Date(from).toISOString() : undefined, to: ok ? new Date(to).toISOString() : undefined }, ok && can('clips:view'));
  const playback = usePlayback();
  const covered = (rec.data?.segments ?? []).some((s) => Date.parse(s.start) <= from && Date.parse(s.end) >= Math.min(to, Date.now()));
  const gap = rec.data?.gaps.find((g) => Date.parse(g.start) < to && Date.parse(g.end) > from);
  const play = () =>
    playback.mutate(
      { cameraId, body: { from: new Date(from).toISOString(), to: new Date(to).toISOString(), format: 'hls', quality: 'main' } },
      {
        onSuccess: (p) => onPlay(isPlayableStream(p.url) ? p.url : null),
        onError: (e) => toast.error(errMsg(e)),
      },
    );
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="recorder-fallback">
      {can('clips:view') && rec.data ? (
        covered ? (
          <Button size="xs" variant="secondary" onClick={play} loading={playback.isPending} data-testid="recorder-play">
            <History aria-hidden /> {t('play')}
          </Button>
        ) : (
          <span className="text-xs text-muted-foreground">{gap ? t(`gap.${gap.reason}`) : t('none')}</span>
        )
      ) : null}
      {can('cameras:live') ? (
        <Button asChild size="xs" variant="ghost">
          <Link href={`/live/${cameraId}`}>
            <Radio aria-hidden /> {t('live')}
          </Link>
        </Button>
      ) : null}
    </div>
  );
}
