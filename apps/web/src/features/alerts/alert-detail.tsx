'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  ArrowLeft, Check, ChevronDown, ChevronUp, CircleCheck, Clapperboard, Eye, FileLock2, History, Image as ImageIcon, ImageOff, Keyboard, Link2, RefreshCw, ScanFace, Siren, ThumbsDown, TrendingUp, X,
} from 'lucide-react';
import { api } from '@/lib/api/client';
import { useCameras, useNames } from '@/lib/api/hooks';
import { asArray, asNumber, asRecord, asString, pickLocale } from '@/lib/api/json';
import { isMockMode } from '@/lib/env';
import type { AckAction, EvidencePack, Severity } from '@/lib/api/types';
import { cn, localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { DocumentButton } from '@/components/common/document-button';
import { Time } from '@/components/common/time';
import { SeverityBadge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { useHydrated } from '@/components/ds/client-only';
import { ConfirmDialog, Dialog, DialogContent, DialogHeader } from '@/components/ds/dialog';
import { Label, Textarea } from '@/components/ds/input';
import { Kbd } from '@/components/ds/kbd';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { toast } from '@/components/ds/toast';
import { AlertStatusBadge, VerificationBadge } from '@/components/wm/alert-card';
import { EscalationProgress, type EscalationLevel } from '@/components/wm/escalation-progress';
import { EventTimelineStrip } from '@/components/wm/event-timeline-strip';
import { SEVERITY_META, asSeverity } from '@/components/wm/severity';
import { sceneKind } from '@/components/wm/sim-scene';
import { VideoPlayer, type VideoMarker } from '@/components/wm/video-player';
import { useCrumb } from '@/components/shell/shell-context';
import { useAlertAction } from './use-alert-action';
import { RecorderFallback } from './recorder-fallback';
import { useAuditLabel } from '@/features/monitor-shared/audit-label';

const PRE_ROLL_S = 5;
const CLIP_S = 30;

function safeUrl(url: string | null | undefined, allowData = false): string | null {
  if (!url) return null;
  if (allowData && /^data:image\/(svg\+xml|jpeg|png|webp)[;,]/.test(url)) return url;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

function DetailSkeleton() {
  return (
    <LoadingRegion className="grid gap-4">
      <Skeleton className="h-8 w-2/3 max-w-lg" />
      <Skeleton className="h-5 w-72" />
      <div className="mt-2 grid gap-4 xl:grid-cols-12">
        <div className="grid gap-4 xl:col-span-8">
          <Skeleton className="aspect-video h-auto w-full" />
          <Skeleton className="h-24" />
        </div>
        <div className="grid content-start gap-4 xl:col-span-4">
          <Skeleton className="h-52" />
          <Skeleton className="h-64" />
        </div>
      </div>
    </LoadingRegion>
  );
}

export function AlertDetail({ id, undoMs }: { id: string; undoMs?: number }) {
  const t = useTranslations('alerts');
  const tx = useTranslations('alertDetail');
  const tc = useTranslations('common');
  const f = useFormatter();
  const locale = useLocale();
  const router = useRouter();
  const { can } = useMe();
  const errMsg = useErrorMessage();
  const names = useNames();
  const cams = useCameras();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const hydrated = useHydrated();

  const [note, setNote] = useState('');
  const [conflict, setConflict] = useState(false);
  const [view, setView] = useState<'clip' | 'snapshot'>('clip');
  const [clipFailed, setClipFailed] = useState(false);
  /** Recorder playback (V10 fallback): a playable URL, 'sim' for the mock scene, or null when not started. */
  const [recorded, setRecorded] = useState<string | null>(null);
  const auditLabel = useAuditLabel();
  const [escalateOpen, setEscalateOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [pack, setPack] = useState<EvidencePack | null>(null);
  const [selectedEvent, setSelectedEvent] = useState<string | null>(null);

  const q = useQuery({ queryKey: ['alert', id], queryFn: () => api.alert(id) });
  const a = q.data;
  const action = useAlertAction({ ...(undoMs !== undefined ? { undoMs } : {}), onConflict: () => setConflict(true) });
  const canAck = can('alerts:ack');
  const canEvents = can('events:read');

  const deliveries = useQuery({ queryKey: ['alert-deliveries', id], queryFn: () => api.alertDeliveries(id), select: (p) => p.items });
  const acks = useQuery({ queryKey: ['alert-acks', id], queryFn: () => api.alertAcks(id), select: (p) => p.items });
  const eventId = a?.event_id;
  const event = useQuery({ queryKey: ['event', eventId], queryFn: () => api.event(eventId!), enabled: Boolean(eventId) && canEvents });
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, enabled: can('users:read'), staleTime: 300_000, select: (p) => new Map(p.items.map((m) => [m.user_id, m.full_name ?? ''])) });
  const policies = useQuery({ queryKey: ['escalation-policies'], queryFn: api.escalationPolicies, enabled: can('alerts:read'), staleTime: 300_000, retry: false, select: (p) => p.items });
  const cameraId = a?.camera_id;
  const related = useQuery({
    queryKey: ['events', { camera: cameraId, around: id }],
    queryFn: () => api.events({ camera_id: cameraId!, limit: 100 }),
    enabled: Boolean(cameraId) && canEvents,
    select: (p) => p.items,
  });
  const audit = useQuery({ queryKey: ['alert-audit', id], queryFn: () => api.audit({ resource_id: id, limit: 50 }), enabled: can('audit:read'), select: (p) => p.items });
  const openList = useQuery({ queryKey: ['alerts', { status: 'open', scope: 'triage' }], queryFn: () => api.alerts({ status: 'open', limit: 100 }), enabled: can('alerts:read'), select: (p) => p.items });
  const clip = useQuery({ queryKey: ['clip-url', a?.clip_id], queryFn: () => api.clipUrl(a!.clip_id!), enabled: Boolean(a?.clip_id) && can('clips:view'), retry: false, staleTime: 60_000 });
  const snapshot = useQuery({ queryKey: ['alert-snapshot', id], queryFn: () => api.alertSnapshotUrl(id), enabled: Boolean(a?.snapshot_key) && canEvents, retry: false, staleTime: 4 * 60_000 });

  const title = a ? localized(a.title, locale) : '';
  useCrumb(title || null);
  const who = useCallback((userId: string | null | undefined) => (userId ? members.data?.get(userId) || t('someone') : t('system')), [members.data, t]);

  const evidence = useMutation({
    mutationFn: () =>
      api.createEvidencePack({
        title: `${pickLocale(a!.title, 'en')} — ${a!.id}`,
        reason: note.trim() || 'Exported from the alert page',
        site_id: a!.site_id ?? undefined,
        event_ids: a!.event_id ? [a!.event_id] : [],
        clip_ids: a!.clip_id ? [a!.clip_id] : [],
      }),
    onSuccess: (p) => {
      setPack(p);
      toast.success(t('evidenceReady', { sha: (p.manifest_sha256 ?? '').slice(0, 12) }));
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const verify = useQuery({ queryKey: ['evidence-verify', pack?.id], queryFn: () => api.verifyEvidencePack(pack!.id!), enabled: Boolean(pack?.id) });

  // ---- navigation between open alerts (j / k) ------------------------------------------------------
  const queue = useMemo(() => [...(openList.data ?? [])].filter((x) => x.status === 'open' || x.id === id).sort((x, y) => (y.created_at ?? '').localeCompare(x.created_at ?? '')), [openList.data, id]);
  const pos = queue.findIndex((x) => x.id === id);
  const nextId = pos >= 0 ? queue[pos + 1]?.id : queue[0]?.id;
  const prevId = pos > 0 ? queue[pos - 1]?.id : undefined;

  const respond = useCallback(
    (act: AckAction) => {
      if (!canAck || !a) return;
      setConflict(false);
      void action.run({ id, action: act, note });
    },
    [canAck, a, action, id, note],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (document.querySelector('[role="dialog"],[role="alertdialog"]')) return;
      const k = e.key.toLowerCase();
      if (k === 'j' && nextId) router.push(`/alerts/${nextId}`);
      else if (k === 'k' && prevId) router.push(`/alerts/${prevId}`);
      else if (k === 'a' && a?.status === 'open') respond('ack');
      else if (k === 'x' && a?.status === 'open') respond('false_alarm');
      else if (k === 'r' && a?.status === 'open') respond('real_incident');
      else if (k === 'e' && canAck && a?.status === 'open') setEscalateOpen(true);
      else if (k === 'n') noteRef.current?.focus();
      else if (e.key === '?') setHelpOpen(true);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [nextId, prevId, router, respond, a?.status, canAck]);

  if (!hydrated || q.isPending) return <DetailSkeleton />;
  if (q.error || !a) {
    return (
      <>
        <BackLink label={t('back')} />
        <Card>
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        </Card>
      </>
    );
  }

  const sev = asSeverity(a.severity);
  const camera = cams.data?.find((c) => c.id === a.camera_id);
  const v = asRecord(event.data?.verification);
  const vState = asString(v.status, a.unverified ? 'unverified' : (event.data?.verification_status ?? 'pending'));
  const score = asNumber(v.score);
  const open = a.status === 'open';
  const startedMs = Date.parse(a.event_started_at ?? a.created_at ?? '');
  const clipStart = startedMs - PRE_ROLL_S * 1000;
  const clipSrc = clipFailed ? null : (safeUrl(clip.data?.url) ?? (recorded && recorded !== 'sim' ? safeUrl(recorded) : null));
  const simulate = !clipSrc && isMockMode && (Boolean(a.clip_id) || recorded === 'sim');
  const stillUrl = safeUrl(snapshot.data?.url, true);
  const hasMoving = Boolean(clipSrc) || simulate;

  const inClip = (iso: string | null | undefined) => {
    const s = (Date.parse(iso ?? '') - clipStart) / 1000;
    return Number.isFinite(s) && s >= 0 && s <= CLIP_S ? s : null;
  };
  const markers: VideoMarker[] = [
    { id: 'start', t: PRE_ROLL_S, label: tx('markers.eventStart'), severity: sev },
    ...(inClip(a.created_at) !== null && inClip(a.created_at) !== PRE_ROLL_S ? [{ id: 'raised', t: inClip(a.created_at)!, label: tx('markers.alertRaised'), severity: 'low' as Severity }] : []),
    ...(deliveries.data ?? [])
      .filter((d) => inClip(d.at) !== null)
      .slice(0, 1)
      .map((d) => ({ id: `d${d.id}`, t: inClip(d.at)!, label: tx('markers.notified', { channel: tc.has(`channels.${d.channel}`) ? tc(`channels.${d.channel}`) : (d.channel ?? '') }), severity: 'info' as Severity })),
  ];

  const policy = policies.data?.find((p) => p.id === a.escalation_policy_id) ?? policies.data?.find((p) => p.is_default);
  const levels: EscalationLevel[] = asArray(policy?.levels).map((raw, i) => {
    const l = asRecord(raw);
    return {
      level: asNumber(l.level) ?? i + 1,
      afterS: asNumber(l.after_s) ?? 0,
      channels: asArray(l.channels).map((c) => asString(c)),
      targets: asArray(l.targets).map((x) => {
        const tg = asRecord(x);
        return tg.watchman_support ? { id: 'support', name: 'WatchMAN', support: true } : { id: asString(tg.user_id), name: who(asString(tg.user_id)) };
      }),
    };
  });

  const dayMs = 24 * 3_600_000;
  const windowFrom = startedMs - dayMs / 2;
  const windowTo = Math.max(startedMs + dayMs / 2, startedMs + 3_600_000);
  const relatedRows = (related.data ?? []).filter((e) => e.rule_id !== 'jewellery.sales.footfall').sort((x, y) => (y.started_at ?? '').localeCompare(x.started_at ?? ''));
  const stripEvents = relatedRows
    .filter((e) => {
      const ms = Date.parse(e.started_at ?? '');
      return ms >= windowFrom && ms <= windowTo;
    })
    .map((e) => ({ id: e.id ?? '', at: e.started_at ?? '', severity: asSeverity(e.severity), label: e.caption ?? e.rule_id ?? '', active: e.id === a.event_id }));
  const others = relatedRows.filter((e) => e.id !== a.event_id).slice(0, 6);

  const share = async () => {
    const url = window.location.href;
    try {
      if (navigator.share && window.matchMedia('(pointer: coarse)').matches) await navigator.share({ title, url });
      else {
        await navigator.clipboard.writeText(url);
        toast.success(tx('linkCopied'));
      }
    } catch {
      toast.error(tx('linkCopyFailed'));
    }
  };

  const responseButtons: { action: AckAction; key: string; icon: typeof Check; variant: 'primary' | 'secondary'; testId?: string }[] = [
    { action: 'ack', key: 'A', icon: Check, variant: 'primary', testId: 'ack-button' },
    { action: 'false_alarm', key: 'X', icon: ThumbsDown, variant: 'secondary', testId: 'false-alarm-button' },
    { action: 'real_incident', key: 'R', icon: Siren, variant: 'secondary', testId: 'real-incident-button' },
  ];

  return (
    <div data-testid="alert-detail">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <BackLink label={t('back')} />
        <div className="flex items-center gap-1">
          {pos >= 0 && queue.length > 1 ? <span className="tabular me-1 text-xs text-faint">{tx('position', { n: pos + 1, total: queue.length })}</span> : null}
          <IconButton label={tx('prev')} shortcut="K" size="sm" variant="outline" disabled={!prevId} onClick={() => prevId && router.push(`/alerts/${prevId}`)} data-testid="alert-prev">
            <ChevronUp aria-hidden />
          </IconButton>
          <IconButton label={tx('next')} shortcut="J" size="sm" variant="outline" disabled={!nextId} onClick={() => nextId && router.push(`/alerts/${nextId}`)} data-testid="alert-next">
            <ChevronDown aria-hidden />
          </IconButton>
          <IconButton label={tx('shortcuts')} shortcut="?" size="sm" className="hidden sm:inline-flex" onClick={() => setHelpOpen(true)}>
            <Keyboard aria-hidden />
          </IconButton>
        </div>
      </div>

      <PageHeader
        title={title}
        meta={
          <>
            <SeverityBadge severity={sev} />
            <AlertStatusBadge status={a.status} />
            <VerificationBadge state={vState} score={score} size="md" />
            <span>{[names.site(a.site_id), names.camera(a.camera_id)].filter(Boolean).join(' · ')}</span>
            <span className="text-faint">
              <Time value={a.created_at ?? null} mode="relative" /> · <Time value={a.created_at ?? null} />
            </span>
          </>
        }
        actions={
          <>
            <Button variant="secondary" size="sm" onClick={() => void share()}>
              <Link2 aria-hidden />
              {tx('share')}
            </Button>
            {can('evidence:export') ? (
              <Button variant="secondary" size="sm" onClick={() => evidence.mutate()} loading={evidence.isPending} data-testid="evidence-pack" className="min-w-0 max-w-full">
                <FileLock2 aria-hidden />
                <span className="truncate">{t('evidencePack')}</span>
              </Button>
            ) : null}
          </>
        }
      />

      {conflict ? (
        <div role="alert" data-testid="conflict-notice" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-[13px] text-warning">
          <RefreshCw className="size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{tx('conflict')}</span>
          <IconButton label={tc('close')} size="xs" tooltip={false} className="text-warning hover:bg-warning/10 hover:text-warning" onClick={() => setConflict(false)}>
            <X aria-hidden />
          </IconButton>
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-12">
        <div className="grid min-w-0 content-start gap-4 xl:col-span-8">
          <Card className="overflow-hidden">
            <div className="p-2 pb-0">
              {view === 'clip' && hasMoving ? (
                <VideoPlayer
                  src={clipSrc}
                  simulate={simulate ? { kind: sceneKind(camera?.kind), seed: a.id ?? '', duration: CLIP_S, accent: `var(--chart-${sev})` } : undefined}
                  markers={markers}
                  label={t('clipOf', { title })}
                  osd={{
                    title: `${camera?.channel ? `CH${String(camera.channel).padStart(2, '0')} ` : ''}${names.camera(a.camera_id)}`,
                    subtitle: names.site(a.site_id),
                    clock: (s) => `${f.dateTime(new Date(clipStart + s * 1000), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })} IST`,
                  }}
                  badges={
                    simulate ? (
                      <span className="inline-flex h-[18px] items-center gap-1 rounded bg-[#e0ad3e] px-1.5 text-[10px] font-bold leading-none text-black" data-testid="demo-footage">
                        <Clapperboard className="size-3" aria-hidden />
                        {tx('demoFootage')}
                      </span>
                    ) : undefined
                  }
                  onError={() => setClipFailed(true)}
                />
              ) : (
                <figure className="relative m-0 aspect-video overflow-hidden rounded-xl bg-video ring-1 ring-inset ring-white/10">
                  {stillUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element -- short-lived signed snapshot URL
                    <img src={stillUrl} alt={t('snapshotOf', { title })} className="absolute inset-0 size-full object-contain" data-testid="alert-snapshot" />
                  ) : (
                    <div className="bg-grid absolute inset-0 grid place-items-center text-white/60">
                      <ImageOff className="size-8" aria-hidden />
                    </div>
                  )}
                  <figcaption className="absolute start-3 top-3 inline-flex h-[18px] items-center gap-1 rounded bg-black/60 px-1.5 text-[10px] font-semibold leading-none text-white/90 ring-1 ring-inset ring-white/15 backdrop-blur">
                    <ImageIcon className="size-3" aria-hidden />
                    {tx('snapshotAt')} <Time value={a.event_started_at ?? a.created_at ?? null} mode="time" />
                  </figcaption>
                </figure>
              )}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <p className="min-w-0 flex-1 text-xs text-muted-foreground" role="status">
                {hasMoving ? (simulate ? tx('demoFootageHint') : tx('clipHint', { seconds: CLIP_S })) : a.clip_id && clip.isPending ? t('clipLoading') : t('clipUnavailable')}
              </p>
              {!hasMoving && a.camera_id && !(a.clip_id && clip.isPending) ? (
                <RecorderFallback
                  cameraId={a.camera_id}
                  from={clipStart}
                  to={clipStart + CLIP_S * 1000}
                  onPlay={(src) => {
                    setRecorded(src ?? 'sim');
                    setView('clip');
                  }}
                />
              ) : null}
              <SegmentedControl
                size="sm"
                label={tx('mediaView')}
                value={hasMoving ? view : 'snapshot'}
                onValueChange={setView}
                options={[
                  { value: 'clip', label: tx('clip'), icon: <Clapperboard aria-hidden /> },
                  { value: 'snapshot', label: tx('snapshot'), icon: <ImageIcon aria-hidden /> },
                ]}
              />
            </div>
          </Card>

          <Card>
            <CardHeader title={tx('cameraTimeline')} description={tx('cameraTimelineHint', { camera: names.camera(a.camera_id) })} icon={<History />} />
            <CardContent className="pt-2">
              {!canEvents ? (
                <EmptyState compact title={tx('noEventAccess')} />
              ) : related.isPending ? (
                <Skeleton className="h-16" />
              ) : related.error ? (
                <ErrorState error={related.error} onRetry={() => void related.refetch()} compact />
              ) : (
                <EventTimelineStrip events={stripEvents} from={windowFrom} to={windowTo} label={tx('cameraTimeline')} onSelect={setSelectedEvent} />
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('verification')} icon={<ScanFace />} actions={<VerificationBadge state={vState} score={score} />} />
              <CardContent className="grid gap-3 pt-2" data-testid="verification-panel">
                {vState === 'unverified' ? (
                  <p className="rounded-lg border border-gold/30 bg-gold-muted px-3 py-2 text-xs leading-relaxed text-gold">{tx('unverifiedNote')}</p>
                ) : null}
                {score !== null ? (
                  <div className="grid gap-1.5">
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="text-muted-foreground">{tx('aiScore')}</span>
                      <span className="tabular text-sm font-semibold">{Math.round(score * 100)}%</span>
                    </div>
                    <Progress value={score * 100} label={tx('aiScore')} tone={score >= 0.8 ? 'brand' : score >= 0.6 ? 'gold' : 'warning'} />
                    <p className="text-2xs text-faint">{tx('threshold', { pct: 60 })}</p>
                  </div>
                ) : null}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-xs">
                  <dt className="text-faint">{tx('provider')}</dt>
                  <dd className="font-mono">{asString(v.provider) || '—'}</dd>
                  <dt className="text-faint">{tx('model')}</dt>
                  <dd className="font-mono">{asString(v.model) || '—'}</dd>
                  {event.data?.confidence !== null && event.data?.confidence !== undefined ? (
                    <>
                      <dt className="text-faint">{tx('detector')}</dt>
                      <dd className="tabular">{Math.round((event.data.confidence ?? 0) * 100)}%</dd>
                    </>
                  ) : null}
                </dl>
                {asString(v.reason) ? (
                  <blockquote className="border-s-2 border-brand-line ps-3 text-[13px] leading-relaxed">
                    <p className="eyebrow mb-0.5">{t('aiReason')}</p>
                    {asString(v.reason)}
                  </blockquote>
                ) : null}
              </CardContent>
            </Card>

            <Card>
              <CardHeader title={t('details')} />
              <CardContent className="pt-2">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
                  <dt className="text-faint">{t('raisedAt')}</dt>
                  <dd>
                    <Time value={a.created_at ?? null} />
                  </dd>
                  <dt className="text-faint">{tx('eventStart')}</dt>
                  <dd>
                    <Time value={a.event_started_at ?? null} />
                  </dd>
                  <dt className="text-faint">{t('rule')}</dt>
                  <dd className="break-all font-mono text-[11px]">{a.rule_id}</dd>
                  <dt className="text-faint">{t('message')}</dt>
                  <dd className="text-[13px] leading-relaxed">{localized(a.body, locale)}</dd>
                  <dt className="text-faint">{tx('alertId')}</dt>
                  <dd className="break-all font-mono text-[11px] text-muted-foreground">{a.id}</dd>
                  {pack?.manifest_sha256 ? (
                    <>
                      <dt className="text-faint">{t('sha256')}</dt>
                      <dd className="break-all font-mono text-[11px]" data-testid="evidence-sha">
                        {pack.manifest_sha256}
                      </dd>
                    </>
                  ) : null}
                </dl>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader title={tx('related')} description={tx('relatedHint')} actions={can('events:read') ? <Link href="/events" className="text-xs font-medium text-primary outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring">{tx('openTimeline')}</Link> : undefined} />
            <CardContent className="pt-1">
              {!canEvents ? (
                <EmptyState compact title={tx('noEventAccess')} />
              ) : related.isPending ? (
                <div className="grid gap-2">
                  <Skeleton className="h-9" />
                  <Skeleton className="h-9" />
                  <Skeleton className="h-9" />
                </div>
              ) : others.length === 0 ? (
                <EmptyState compact title={tx('noRelated')} description={tx('noRelatedHint')} />
              ) : (
                <ul data-testid="related-events">
                  {others.map((e) => {
                    const m = SEVERITY_META[asSeverity(e.severity)];
                    const Icon = m.icon;
                    return (
                      <li key={e.id} data-selected={selectedEvent === e.id || undefined} className="flex items-center gap-3 border-b border-border-subtle py-2 last:border-b-0 data-[selected]:rounded-md data-[selected]:bg-accent/50">
                        <span aria-hidden className={cn('grid size-6 shrink-0 place-items-center rounded-md', m.bg, m.text)}>
                          <Icon className="size-3" strokeWidth={2.5} />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[13px]">{e.caption ?? e.rule_id}</span>
                        <VerificationBadge state={e.verification_status ?? 'pending'} />
                        <Time value={e.started_at ?? null} mode="relative" className="w-24 shrink-0 text-end text-xs text-faint" />
                      </li>
                    );
                  })}
                </ul>
              )}
            </CardContent>
          </Card>
        </div>

        <div className="grid min-w-0 content-start gap-4 xl:col-span-4">
          {canAck ? (
            <Card data-testid="respond-card">
              <CardHeader title={t('respond')} actions={!open ? <AlertStatusBadge status={a.status} size="sm" /> : undefined} />
              <CardContent className="grid gap-3 pt-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="ack-note">{t('note')}</Label>
                  <Textarea ref={noteRef} id="ack-note" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} rows={2} placeholder={tx('notePlaceholder')} />
                </div>
                <div className="grid gap-2">
                  <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-3 xl:grid-cols-1 2xl:grid-cols-3">
                    {responseButtons.map((b) => (
                      <Button key={b.action} variant={b.variant} onClick={() => respond(b.action)} disabled={action.busy.has(id) || a.status === (b.action === 'ack' ? 'acknowledged' : b.action)} data-testid={b.testId} className="justify-between">
                        <span className="flex min-w-0 items-center gap-1.5">
                          <b.icon aria-hidden />
                          <span className="truncate">{t(`actions.${b.action}`)}</span>
                        </span>
                        <Kbd className={cn('hidden lg:inline-flex', b.variant === 'primary' && 'border-primary-foreground/25 bg-primary-foreground/10 text-primary-foreground')}>{b.key}</Kbd>
                      </Button>
                    ))}
                  </div>
                  <Button variant="destructive-outline" onClick={() => setEscalateOpen(true)} disabled={!open || action.busy.has(id)} className="justify-between" data-testid="escalate-button">
                    <span className="flex items-center gap-1.5">
                      <TrendingUp aria-hidden />
                      {t('actions.escalate')}
                    </span>
                    <Kbd className="hidden lg:inline-flex">E</Kbd>
                  </Button>
                </div>
                <p className="text-2xs leading-relaxed text-faint">{open ? tx('respondHint') : tx('respondedHint')}</p>
              </CardContent>
            </Card>
          ) : (
            <Card>
              <EmptyState compact icon={<Eye />} title={tx('viewOnly')} description={tx('viewOnlyHint')} />
            </Card>
          )}

          {pack ? (
            <Card data-testid="evidence-card">
              <CardHeader title={tx('evidenceTitle')} icon={<FileLock2 />} />
              <CardContent className="grid gap-2 pt-2">
                {verify.data ? (
                  <p className={cn('flex items-center gap-2 text-xs', verify.data.valid ? 'text-success' : 'text-destructive')} role="status" data-testid="evidence-verified">
                    {verify.data.valid ? <CircleCheck className="size-4 shrink-0" aria-hidden /> : null}
                    {verify.data.valid ? t('evidenceValid', { algo: verify.data.algorithm ?? '' }) : t('evidenceInvalid')}
                  </p>
                ) : (
                  <Skeleton className="h-5" />
                )}
                {pack.id ? <DocumentButton label={t('evidencePdf')} load={() => api.evidencePackPdf(pack.id!)} data-testid="evidence-pdf" /> : null}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader title={tx('escalation')} description={policy?.name ? tx('policy', { name: policy.name }) : undefined} />
            <CardContent className="pt-3">
              {deliveries.isPending || acks.isPending ? (
                <div className="grid gap-3">
                  <Skeleton className="h-14" />
                  <Skeleton className="h-14" />
                </div>
              ) : deliveries.error ? (
                <ErrorState error={deliveries.error} onRetry={() => void deliveries.refetch()} compact />
              ) : (
                <EscalationProgress
                  levels={levels}
                  currentLevel={a.escalation_level ?? 1}
                  open={open}
                  createdAt={a.created_at}
                  nextEscalationAt={a.next_escalation_at}
                  deliveries={(deliveries.data ?? []).map((d) => ({ id: d.id ?? 0, recipientId: d.recipient_user_id ?? null, channel: d.channel ?? '', status: d.status ?? '', at: d.at ?? null, error: d.error ?? null }))}
                  acks={(acks.data ?? []).map((k) => ({ id: k.id ?? '', name: who(k.user_id), action: k.action ?? '', via: k.via ?? '', at: k.at ?? null, note: k.note ?? null }))}
                />
              )}
            </CardContent>
          </Card>

          {can('audit:read') ? (
            <Card>
              <CardHeader title={tx('audit')} description={tx('auditHint')} />
              <CardContent className="pt-3">
                {audit.isPending ? (
                  <Skeleton className="h-20" />
                ) : audit.error ? (
                  <ErrorState error={audit.error} onRetry={() => void audit.refetch()} compact />
                ) : (audit.data ?? []).length === 0 ? (
                  <EmptyState compact icon={<History />} title={tx('noAudit')} />
                ) : (
                  <Timeline label={tx('audit')} data-testid="audit-trail">
                    {(audit.data ?? []).slice(0, 8).map((e, i, arr) => (
                      <TimelineItem
                        key={e.id}
                        icon={<History />}
                        title={
                          <>
                            <span className="font-medium">{who(e.actor_id)}</span> <span className="text-muted-foreground">{auditLabel(e.action)}</span>
                          </>
                        }
                        meta={<Time value={e.occurred_at ?? null} mode="relative" />}
                        last={i === arr.length - 1}
                      />
                    ))}
                  </Timeline>
                )}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={escalateOpen}
        onOpenChange={setEscalateOpen}
        title={t('escalateTitle')}
        description={t('escalateDescription')}
        confirmLabel={t('actions.escalate')}
        onConfirm={() => action.run({ id, action: 'escalate', note })}
      />
      <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
        <DialogContent size="sm">
          <DialogHeader title={tx('shortcuts')} description={tx('shortcutsHint')} />
          <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 text-[13px]">
            {(
              [
                ['J', tx('next')],
                ['K', tx('prev')],
                ['A', t('actions.ack')],
                ['X', t('actions.false_alarm')],
                ['R', t('actions.real_incident')],
                ['E', t('actions.escalate')],
                ['N', tx('focusNote')],
                ['Space', tx('playPause')],
                ['← →', tx('seek')],
                [', .', tx('frameStep')],
                ['[ ]', tx('speed')],
                ['M', tx('nextMarker')],
                ['S', tx('saveSnapshot')],
                ['F', tx('fullscreen')],
              ] as const
            ).map(([k, label]) => (
              <div key={k} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="flex justify-end gap-1">
                  {k.split(' ').map((p) => (
                    <Kbd key={p}>{p}</Kbd>
                  ))}
                </dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function BackLink({ label }: { label: string }) {
  return (
    <Link href="/alerts" className="inline-flex items-center gap-1 rounded-sm text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden /> {label}
    </Link>
  );
}
