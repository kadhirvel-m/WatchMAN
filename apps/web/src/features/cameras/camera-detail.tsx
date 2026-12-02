'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { ArrowLeft, Pause, Play, RefreshCw, Shapes } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import type { Camera } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { QueryView, useErrorMessage } from '@/components/common/states';
import { CameraStatusBadge } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { useMe } from '@/components/common/me-context';
import { LiveSnapshot } from './live-snapshot';

export function CameraDetail({ id }: { id: string }) {
  const t = useTranslations('cameras');
  const { can } = useMe();
  const qc = useQueryClient();
  const errMsg = useErrorMessage();
  const [paused, setPaused] = useState(false);
  const cam = useQuery({ queryKey: ['cameras', id], queryFn: () => api.camera(id), refetchInterval: 15_000 });
  const toggle = useMutation({
    mutationFn: (v: boolean) => api.updateCamera(id, { analysis_enabled: v }),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ['cameras', id] });
      const prev = qc.getQueryData<Camera>(['cameras', id]);
      if (prev) qc.setQueryData<Camera>(['cameras', id], { ...prev, analysis_enabled: v });
      return { prev };
    },
    onError: (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(['cameras', id], ctx.prev);
      toast.error(errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['cameras'] }),
  });
  const reconnect = useMutation({
    mutationFn: () => api.reconnectCamera(id),
    onSuccess: (r) => {
      toast.success(t('reconnectRequested'));
      // the stream supervisor re-opens RTSP within seconds; refresh status shortly after
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['cameras', id] }), 5_000);
      return r;
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const names = useNames();
  const health = useQuery({
    queryKey: ['camera-health', 'camera', id],
    queryFn: () => api.cameraHealth({ limit: 500 }),
    select: (p) => p.items.find((h) => h.camera_id === id) ?? null,
    refetchInterval: 15_000,
  });

  return (
    <>
      <Link href="/cameras" className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <QueryView query={cam} rows={5}>
        {(c) => (
          <>
            <PageHeader
              title={c.name ?? ''}
              description={`${names.site(c.site_id)} · ${t('channel', { n: c.channel ?? 0 })}`}
              actions={
                <>
                  <CameraStatusBadge status={c.status} />
                  {can('cameras:manage') ? (
                    <Button variant="outline" onClick={() => reconnect.mutate()} loading={reconnect.isPending} data-testid="camera-reconnect">
                      <RefreshCw aria-hidden /> {t('reconnect')}
                    </Button>
                  ) : null}
                  {can('zones:read') ? (
                    <Button variant="outline" asChild>
                      <Link href={`/cameras/${c.id}/zones`}>
                        <Shapes aria-hidden /> {t('editZones')}
                      </Link>
                    </Button>
                  ) : null}
                </>
              }
            />
            <div className="grid gap-5 lg:grid-cols-[2fr_1fr]">
              <Card>
                <CardContent className="grid gap-2 p-2">
                  {can('cameras:live') ? <LiveSnapshot cameraId={c.id} alt={t('snapshotAlt', { name: c.name ?? '' })} intervalMs={2000} paused={paused} /> : null}
                  <div className="flex items-center justify-between px-1">
                    <span className="text-xs text-muted-foreground">{t('liveHint')}</span>
                    <Button size="sm" variant="ghost" onClick={() => setPaused((p) => !p)} aria-pressed={paused}>
                      {paused ? <Play aria-hidden /> : <Pause aria-hidden />}
                      {paused ? t('resume') : t('pause')}
                    </Button>
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>{t('health')}</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-4">
                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                    <dt className="text-muted-foreground">{t('lastFrame')}</dt>
                    <dd><Time value={c.last_frame_at} mode="relative" /></dd>
                    <dt className="text-muted-foreground">{t('fps')}</dt>
                    <dd className="tabular">{health.data?.fps_in ?? '—'}</dd>
                    <dt className="text-muted-foreground">{t('bitrate')}</dt>
                    <dd className="tabular">{health.data?.bitrate_kbps ?? '—'} kbps</dd>
                    <dt className="text-muted-foreground">{t('stream')}</dt>
                    <dd>{t(`streams.${c.use_main_stream ? 'main' : 'sub'}`)}</dd>
                    {c.status_reason ? (
                      <>
                        <dt className="text-muted-foreground">{t('reason')}</dt>
                        <dd className="text-warning">{c.status_reason}</dd>
                      </>
                    ) : null}
                  </dl>
                  {can('cameras:write') ? (
                    <div className="flex items-center justify-between gap-3">
                      <Label htmlFor="analysis">{t('analysis')}</Label>
                      <Switch id="analysis" checked={Boolean(c.analysis_enabled)} onCheckedChange={(v) => toggle.mutate(v)} />
                    </div>
                  ) : null}
                </CardContent>
              </Card>
            </div>
          </>
        )}
      </QueryView>
    </>
  );
}
