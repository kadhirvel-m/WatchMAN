'use client';
/**
 * /live/[cameraId] — one camera, live and recorded:
 *  - live via a live session (WebRTC/HLS when playable; otherwise refreshed snapshots, with the reason — V03),
 *  - recorded playback picked on the day's recording timeline (gaps explained), switching live ↔ recorded,
 *  - save a clip (≤ 120 s), share a time-boxed live link (BL-35), siren / talk-down with cooldown (BL-13).
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { Clapperboard, Copy, History, Megaphone, Radio, Scissors, Share2, Siren, TriangleAlert } from 'lucide-react';
import { api, ApiError, get, post } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import { isMockMode } from '@/lib/env';
import { usePlayback, useRecordings } from '@/lib/api/platform';
import { localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Button } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader } from '@/components/ds/dialog';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { tileState } from '@/components/wm/camera-tile';
import { sceneKind } from '@/components/wm/sim-scene';
import { VideoPlayer } from '@/components/wm/video-player';
import { useCrumb } from '@/components/shell/shell-context';
import { BackLink, DetailSkeleton, MonError, gateHint, useWriteGate } from '@/features/monitor-shared/ui';
import { DAY, MINUTE, isPlayableStream, istMidnight } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { useLiveSessions } from './use-live-sessions';
import { RecordingTimeline } from './recording-timeline';

const MAX_CLIP_S = 120;
const WINDOW_MS = 10 * MINUTE;

export function CameraLive({ cameraId }: { cameraId: string }) {
  const t = useTranslations('monCamera');
  const f = useFormatter();
  const { can } = useMe();
  const names = useNames();
  const now = useNow({ updateInterval: 30_000 }).getTime();
  const cam = useQuery({ queryKey: ['cameras', 'one', cameraId], queryFn: () => api.camera(cameraId), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
  const c = cam.data;
  useCrumb(c?.name ?? null);
  const [mode, setMode] = useState<'live' | 'recorded'>('live');
  const [day, setDay] = useState(() => istMidnight(Date.now()));
  const [cursor, setCursor] = useState<number | null>(null);
  const [clipOpen, setClipOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);

  const offline = tileState(c?.status) === 'offline';
  const live = useLiveSessions(c && mode === 'live' && !offline ? [cameraId] : [], { quality: 'main', max: 1 });
  const session = live.sessions.get(cameraId);
  const snapshot = useQuery({
    queryKey: ['snapshot', cameraId, 'main'],
    queryFn: () => api.cameraSnapshot(cameraId, 'main'),
    enabled: Boolean(c) && mode === 'live' && !isMockMode && !session?.url,
    refetchInterval: () => (typeof document !== 'undefined' && document.visibilityState !== 'visible' ? false : 5_000), // also evaluated during SSR
    retry: false,
  });

  const dayEnd = Math.min(day + DAY, now);
  const rec = useRecordings(cameraId, { from: new Date(day).toISOString(), to: new Date(dayEnd).toISOString() }, mode === 'recorded' && can('clips:view'));
  const playback = usePlayback();
  const [playSrc, setPlaySrc] = useState<{ url: string | null; from: number } | null>(null);
  const seek = (ms: number) => {
    setCursor(ms);
    const from = Math.min(ms, now - WINDOW_MS);
    playback.mutate(
      { cameraId, body: { from: new Date(from).toISOString(), to: new Date(from + WINDOW_MS).toISOString(), format: 'hls', quality: 'main' } },
      {
        onSuccess: (p) => setPlaySrc({ url: isPlayableStream(p.url) ? p.url : null, from }),
        onError: (e) => {
          setPlaySrc(null);
          toast.error(e instanceof ApiError && e.status === 404 ? t('noRecording') : String(e.message));
        },
      },
    );
  };

  if (cam.isPending) return <DetailSkeleton />;
  if (cam.error || !c) {
    return (
      <>
        <BackLink href="/live" label={t('back')} />
        <Card>{cam.error instanceof ApiError && cam.error.status === 404 ? <EmptyState title={t('notFound')} description={t('notFoundHint')} /> : <MonError error={cam.error} onRetry={() => void cam.refetch()} />}</Card>
      </>
    );
  }

  const osd = (start: number) => ({
    title: `${c.channel ? `CH${String(c.channel).padStart(2, '0')} ` : ''}${c.name ?? ''}`,
    subtitle: names.site(c.site_id),
    clock: (s: number) => `${f.dateTime(new Date(start + s * 1000), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })} IST`,
  });
  const fallbackText = session?.fallback && session.fallback !== 'unplayable' ? t(`fallback.${session.fallback}`) : offline ? t('fallback.camera_offline') : null;
  const liveStill = session?.snapshotUrl ?? snapshot.data?.url ?? null;

  return (
    <>
      <BackLink href="/live" label={t('back')} />
      <PageHeader
        title={c.name ?? ''}
        description={names.site(c.site_id)}
        meta={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={offline ? 'danger' : tileState(c.status) === 'online' ? 'success' : 'warning'} size="sm">{t(`state.${tileState(c.status)}`)}</Badge>
            {session ? <Badge tone="info" size="sm" data-testid="session-mode">{t(`mode.${session.url ? session.mode : 'snapshot'}`)}</Badge> : null}
            {session?.viewers ? <Badge tone="neutral" size="sm">{t('viewers', { count: session.viewers })}</Badge> : null}
          </div>
        }
        actions={
          <div className="flex flex-wrap gap-2">
            <SegmentedControl value={mode} onValueChange={setMode} label={t('modeLabel')} size="sm" options={[{ value: 'live', label: t('live'), icon: <Radio /> }, { value: 'recorded', label: t('recorded'), icon: <History /> }]} />
            {can('evidence:export') || can('clips:view') ? (
              <Button size="sm" variant="secondary" onClick={() => setClipOpen(true)} data-testid="save-clip">
                <Scissors aria-hidden /> {t('saveClip')}
              </Button>
            ) : null}
            <Button size="sm" variant="secondary" onClick={() => setShareOpen(true)} data-testid="share-live">
              <Share2 aria-hidden /> {t('share')}
            </Button>
          </div>
        }
      />
      <div className="grid gap-4 xl:grid-cols-12">
        <div className="grid min-w-0 content-start gap-4 xl:col-span-8">
          <Card className="overflow-hidden">
            <div className="p-2 pb-0">
              {mode === 'live' ? (
                session?.url ? (
                  <VideoPlayer
                    src={session.url}
                    live
                    label={t('liveOf', { camera: c.name ?? '' })}
                    osd={osd(now)}
                    fallback={<SignedImg src={liveStill} alt={t('liveOf', { camera: c.name ?? '' })} className="absolute inset-0 size-full object-contain" fallbackLabel={t('noPicture')} />}
                  />
                ) : isMockMode && !offline ? (
                  <VideoPlayer
                    simulate={{ kind: sceneKind(c.kind), seed: cameraId, duration: 60 }}
                    label={t('liveOf', { camera: c.name ?? '' })}
                    osd={osd(now)}
                    badges={<Badge tone="gold" size="sm" data-testid="demo-footage"><Clapperboard aria-hidden />{t('demo')}</Badge>}
                  />
                ) : (
                  <figure className="relative m-0 aspect-video overflow-hidden rounded-xl bg-video">
                    <SignedImg src={liveStill} alt={t('liveOf', { camera: c.name ?? '' })} className="absolute inset-0 size-full object-contain" fallbackLabel={t('noPicture')} />
                  </figure>
                )
              ) : playSrc ? (
                <VideoPlayer
                  key={playSrc.from}
                  src={playSrc.url}
                  simulate={!playSrc.url && isMockMode ? { kind: sceneKind(c.kind), seed: `${cameraId}${playSrc.from}`, duration: WINDOW_MS / 1000 } : undefined}
                  label={t('recordedOf', { camera: c.name ?? '' })}
                  osd={osd(playSrc.from)}
                  badges={!playSrc.url ? <Badge tone="gold" size="sm"><Clapperboard aria-hidden />{t('demo')}</Badge> : undefined}
                />
              ) : (
                <div className="grid aspect-video place-items-center rounded-xl bg-video text-sm text-white/70">{t('pickMoment')}</div>
              )}
            </div>
            <div className="px-3 py-2 text-xs text-muted-foreground" role="status">
              {mode === 'live'
                ? fallbackText ?? (session?.url ? t('liveHint') : live.paused ? t('paused') : t('snapshotHint'))
                : playback.isPending
                  ? t('loadingRecording')
                  : playSrc
                    ? t('playingFrom', { time: f.dateTime(new Date(playSrc.from), { hour: '2-digit', minute: '2-digit', hour12: false }) })
                    : t('recordedHint')}
            </div>
          </Card>
          {mode === 'recorded' ? (
            <Card>
              <CardHeader
                title={t('timeline')}
                description={t('timelineHint')}
                actions={
                  <Input
                    type="date"
                    aria-label={t('day')}
                    className="h-8 w-40"
                    value={new Date(day + 330 * MINUTE).toISOString().slice(0, 10)}
                    max={new Date(now + 330 * MINUTE).toISOString().slice(0, 10)}
                    onChange={(e) => {
                      const ms = Date.parse(`${e.target.value}T00:00:00+05:30`);
                      if (Number.isFinite(ms)) {
                        setDay(ms);
                        setPlaySrc(null);
                        setCursor(null);
                      }
                    }}
                  />
                }
              />
              <CardContent>
                {!can('clips:view') ? (
                  <p className="text-sm text-muted-foreground">{t('needsClips')}</p>
                ) : rec.error ? (
                  <MonError compact error={rec.error} onRetry={() => void rec.refetch()} />
                ) : (
                  <RecordingTimeline from={day} to={day + DAY} data={rec.data} cursor={cursor} onSeek={seek} label={t('timelineSlider')} loading={rec.isPending} />
                )}
                {(rec.data?.events.length ?? 0) > 0 ? (
                  <ul className="mt-3 flex flex-wrap gap-1.5">
                    {rec.data!.events.slice(0, 12).map((e) => (
                      <li key={e.id}>
                        <Button size="xs" variant="outline" onClick={() => seek(Date.parse(e.at) - 10_000)}>
                          {f.dateTime(new Date(e.at), { hour: '2-digit', minute: '2-digit', hour12: false })}
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
        </div>
        <div className="grid content-start gap-4 xl:col-span-4">
          <DeterrenceCard siteId={c.site_id ?? ''} />
          <Card>
            <CardHeader title={t('about')} />
            <CardContent className="grid gap-2 text-sm">
              <p className="text-muted-foreground">{t('aboutHint')}</p>
              <div className="flex flex-wrap gap-2">
                {can('cameras:read') ? (
                  <Button asChild size="sm" variant="ghost">
                    <Link href={`/cameras/${cameraId}`}>{t('settings')}</Link>
                  </Button>
                ) : null}
                {can('events:read') ? (
                  <Button asChild size="sm" variant="ghost">
                    <Link href={`/events?camera=${cameraId}`}>{t('events')}</Link>
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
      {clipOpen ? <ClipDialog cameraId={cameraId} defaultEnd={mode === 'recorded' && cursor ? cursor + 30_000 : now - 60_000} onClose={() => setClipOpen(false)} /> : null}
      {shareOpen ? <ShareDialog cameraIds={[cameraId]} onClose={() => setShareOpen(false)} /> : null}
    </>
  );
}

function toLocalInput(ms: number) {
  return new Date(ms + 330 * MINUTE).toISOString().slice(0, 19);
}

export function ClipDialog({ cameraId, defaultEnd, onClose, eventId }: { cameraId: string; defaultEnd: number; onClose: () => void; eventId?: string }) {
  const t = useTranslations('monCamera.clip');
  const tg = useTranslations('monShared');
  const errMsg = useErrorMessage();
  const gate = useWriteGate();
  const router = useRouter();
  const nowMs = useNow({ updateInterval: 10_000 }).getTime();
  const [from, setFrom] = useState(toLocalInput(defaultEnd - 30_000));
  const [to, setTo] = useState(toLocalInput(defaultEnd));
  const fromMs = Date.parse(`${from}+05:30`);
  const toMs = Date.parse(`${to}+05:30`);
  const len = (toMs - fromMs) / 1000;
  const error = !Number.isFinite(len) ? t('invalid') : len <= 0 ? t('order') : len > MAX_CLIP_S ? t('tooLong', { max: MAX_CLIP_S }) : toMs > nowMs ? t('future') : undefined;
  const create = useMutation({
    mutationFn: () => post('/clips', { body: { camera_id: cameraId, from: new Date(fromMs).toISOString(), to: new Date(toMs).toISOString(), quality: 'main', ...(eventId ? { event_id: eventId } : {}) } }),
    onSuccess: (c) => {
      toast.success(c.status === 'failed' ? t('failed') : t('requested'), { action: { label: tg('open'), onClick: () => router.push(`/clips/${c.id}`) } });
      onClose();
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('title')} description={t('description', { max: MAX_CLIP_S })} />
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!error) create.mutate();
          }}
        >
          <Field label={t('from')}>{(p) => <Input {...p} type="datetime-local" step={1} value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
          <Field label={t('to')} error={error}>{(p) => <Input {...p} type="datetime-local" step={1} value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
          {!error ? <p className="text-xs text-muted-foreground">{t('length', { seconds: Math.round(len) })}</p> : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {tg('cancel')}
            </Button>
            <Button type="submit" disabled={Boolean(error) || !gate.allowed} title={gateHint(tg, gate.reason)} loading={create.isPending} data-testid="clip-submit">
              <Scissors aria-hidden /> {t('submit')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ShareDialog({ cameraIds, onClose }: { cameraIds: string[]; onClose: () => void }) {
  const t = useTranslations('monCamera.shareDialog');
  const tg = useTranslations('monShared');
  const errMsg = useErrorMessage();
  const gate = useWriteGate();
  const [minutes, setMinutes] = useState<'15' | '30' | '60' | '120'>('30');
  const [label, setLabel] = useState('');
  const [phone, setPhone] = useState('');
  const phoneErr = phone && !/^\+?\d[\d\s-]{8,14}$/.test(phone) ? t('phoneInvalid') : undefined;
  const create = useMutation({
    mutationFn: () => post('/live-shares', { body: { camera_ids: cameraIds, expires_minutes: Number(minutes), ...(label.trim() ? { label: label.trim() } : {}), ...(phone.trim() ? { recipient_phone: phone.replace(/\s|-/g, '') } : {}) } }),
    onError: (e) => toast.error(errMsg(e)),
  });
  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success(tg('copied'));
    } catch {
      toast.error(tg('copyFailed'));
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent size="sm">
        <DialogHeader title={t('title')} description={t('description')} />
        {create.data ? (
          <div className="grid gap-3" data-testid="share-created">
            <p className="text-sm">{t('created', { minutes: Number(minutes) })}</p>
            <div className="flex gap-2">
              <Input readOnly value={create.data.url ?? ''} aria-label={t('link')} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
              <Button variant="secondary" onClick={() => void copy(create.data.url ?? '')}>
                <Copy aria-hidden /> {tg('copyLink')}
              </Button>
            </div>
            <DialogFooter>
              <Button onClick={onClose}>{tg('close')}</Button>
            </DialogFooter>
          </div>
        ) : (
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (!phoneErr) create.mutate();
            }}
          >
            <div className="grid gap-1.5">
              <label htmlFor="share-min" className="text-sm font-medium">{t('expires')}</label>
              <Select id="share-min" value={minutes} onValueChange={setMinutes} options={(['15', '30', '60', '120'] as const).map((m) => ({ value: m, label: t('minutes', { minutes: Number(m) }) }))} />
            </div>
            <Field label={t('label')} hint={t('labelHint')}>{(p) => <Input {...p} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />}</Field>
            <Field label={t('phone')} hint={t('phoneHint')} error={phoneErr}>{(p) => <Input {...p} inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98400 12345" />}</Field>
            <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {t('warning')}
            </p>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={onClose}>
                {tg('cancel')}
              </Button>
              <Button type="submit" loading={create.isPending} disabled={!gate.allowed || Boolean(phoneErr)} title={gateHint(tg, gate.reason)} data-testid="share-submit">
                <Share2 aria-hidden /> {t('create')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** BL-13 siren / talk-down for the camera's site, with the gateway's cooldown shown as a countdown. */
export function DeterrenceCard({ siteId, alertId }: { siteId: string; alertId?: string }) {
  const t = useTranslations('monCamera.deterrence');
  const locale = useLocale();
  const { can } = useMe();
  const gate = useWriteGate('emergency:trigger');
  const tg = useTranslations('monShared');
  const errMsg = useErrorMessage();
  const now = useNow({ updateInterval: 1000 }).getTime();
  const outputs = useQuery({ queryKey: ['deterrence', 'outputs', siteId], queryFn: () => get('/deterrence/outputs', { query: { site_id: siteId } }), enabled: Boolean(siteId), select: (p) => p.items.filter((o) => o.site_id === siteId) });
  const messages = useQuery({ queryKey: ['deterrence', 'messages', locale], queryFn: () => get('/deterrence/messages', { query: { language: locale } }), select: (p) => p.items });
  const [cooldown, setCooldown] = useState<Record<string, number>>({});
  const [confirm, setConfirm] = useState<{ id: string; name: string } | null>(null);
  const [message, setMessage] = useState<string>('');
  const msg = message || messages.data?.[0]?.id || '';
  const trigger = useMutation({
    mutationFn: (id: string) => post('/deterrence/outputs/{id}/trigger', { params: { id }, body: { ...(msg ? { message_id: msg } : {}), ...(alertId ? { alert_id: alertId } : {}), reason: 'Triggered from the camera page' } }),
    onSuccess: (r) => {
      if (r.cooldown_until) setCooldown((c) => ({ ...c, [r.output_id]: Date.parse(r.cooldown_until!) }));
      toast[r.status === 'sent' ? 'success' : 'error'](t(`result.${r.status}`));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const items = useMemo(() => outputs.data ?? [], [outputs.data]);
  return (
    <Card data-testid="deterrence-card">
      <CardHeader title={t('title')} description={t('description')} icon={<Megaphone />} />
      {/* minmax(0,1fr): long message names must not widen the card past a narrow side column. */}
      <CardContent className="grid grid-cols-[minmax(0,1fr)] gap-3">
        {outputs.isPending ? (
          <p className="text-xs text-muted-foreground">{tg('refresh')}…</p>
        ) : outputs.error ? (
          <MonError compact error={outputs.error} onRetry={() => void outputs.refetch()} />
        ) : !items.length ? (
          <p className="text-sm text-muted-foreground">{t('none')}</p>
        ) : (
          <>
            {messages.data?.length ? (
              <div className="grid gap-1.5">
                <label htmlFor="det-msg" className="text-xs font-medium">{t('message')}</label>
                <Select id="det-msg" size="sm" value={msg} onValueChange={setMessage} options={messages.data.map((m) => ({ value: m.id, label: `${localized(m.name, locale)} · ${m.duration_s}s` }))} />
              </div>
            ) : null}
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
              {items.map((o) => {
                const left = Math.max(0, Math.ceil(((cooldown[o.id] ?? (o.last_triggered_at ? Date.parse(o.last_triggered_at) + o.cooldown_s * 1000 : 0)) - now) / 1000));
                return (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-2">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{o.name}</span>
                      <span className="text-xs text-muted-foreground">{t(`kind.${o.kind}`)} · {t(`status.${o.status}`)}</span>
                    </span>
                    {can('emergency:trigger') ? (
                      <Button size="sm" variant="destructive-outline" disabled={!gate.allowed || left > 0 || o.status === 'offline'} title={gateHint(tg, gate.reason)} onClick={() => setConfirm({ id: o.id, name: o.name })} data-testid="deterrence-trigger">
                        <Siren aria-hidden /> {left > 0 ? t('cooldown', { seconds: left }) : t('trigger')}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {!can('emergency:trigger') ? <p className="text-xs text-muted-foreground">{t('noPermission')}</p> : null}
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={t('confirmTitle', { name: confirm?.name ?? '' })}
        description={t('confirmDescription')}
        confirmLabel={t('trigger')}
        onConfirm={() => {
          if (confirm) trigger.mutate(confirm.id);
          setConfirm(null);
        }}
      />
    </Card>
  );
}

