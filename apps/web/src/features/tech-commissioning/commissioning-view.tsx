'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle, Camera as CameraIcon, CheckCircle2, HardDrive, Image as ImageIcon, Pencil, PlugZap, Radar, RefreshCw, Send, ShieldAlert, Target, XCircle } from 'lucide-react';
import { ApiError, get, patch, post } from '@/lib/api/client';
import { pickLocale } from '@/lib/api/json';
import type { Camera, SiteSurvey } from '@/lib/api/types';
import { Time } from '@/components/common/time';
import { Badge, StatusDot, type StatusTone } from '@/components/ds/badge';
import { Button, buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { Checkbox, Switch } from '@/components/ds/controls';
import { Field, Input, Textarea } from '@/components/ds/input';
import { Breadcrumbs, PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Sheet, SheetContent } from '@/components/ds/sheet';
import { EmptyState, ErrorState, LoadingRegion, Skeleton, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { cn } from '@/lib/utils';
import { DefinitionList, SheetBody } from '@/features/dealer-shared/components';
import { JobSteps, SpeedTest } from '@/features/tech-shared/components';
import { STATUS_TONE, jobMeta, withMeta } from '@/features/tech-shared/model';
import { useJob, useSaveSurvey, useSurvey } from '@/features/tech-shared/queries';

export const VENDORS = ['hikvision', 'dahua', 'cpplus', 'prama', 'xmeye', 'uniview', 'onvif', 'generic'] as const;
export const recorderTestSchema = z.object({
  vendor: z.enum(VENDORS),
  host: z.string().trim().regex(/^[A-Za-z0-9.:-]{1,253}$/, 'host'),
  rtsp_port: z.coerce.number().int('integer').min(1, 'port').max(65535, 'port'),
  username: z.string().trim().min(1, 'required').max(128, 'max'),
  password: z.string().min(1, 'required').max(256, 'max'),
});
export type RecorderTestValues = z.infer<typeof recorderTestSchema>;
/** Private IPv4 subnet, /24 or smaller (matches the discover operation). */
export const PRIVATE_CIDR = /^(10|172\.(1[6-9]|2\d|3[01])|192\.168)\.[\d.]+\/(2[4-9]|3[0-2])$/;

export const CAMERA_TONE: Record<string, StatusTone> = { online: 'online', degraded: 'degraded', offline: 'offline', unreachable: 'offline', pending: 'idle', tampered: 'tampered' };
const forbidden = (e: unknown) => e instanceof ApiError && e.status === 403;
const nativeSelect = 'h-9 w-full rounded-md border border-border bg-inset px-2.5 text-[13px] text-foreground outline-none focus-visible:outline-2 focus-visible:outline-ring';

export function CameraCommissioning({ id }: { id: string }) {
  const t = useTranslations('commissioning');
  const ts = useTranslations('survey');
  const tj = useTranslations('techJobs');
  const tt = useTranslations('tech');
  const job = useJob(id);
  const survey = useSurvey(id);
  const siteId = job.data?.site_id ?? '';
  const cams = useQuery({ queryKey: ['tech', 'cameras', siteId], queryFn: () => get('/cameras', { query: { site_id: siteId, limit: 100 } }), enabled: !!siteId });
  const [tab, setTab] = useState('connect');

  if (job.isPending) return <LoadingRegion><Skeleton className="mb-6 h-8 w-64" /><Skeleton className="mb-4 h-10 w-80" /><Skeleton className="h-72 rounded-xl" /></LoadingRegion>;
  if (job.error && !job.data) {
    if (job.error instanceof ApiError && job.error.status === 404) return <EmptyState icon={<XCircle />} title={ts('notFound')} description={ts('notFoundHint')} action={<Link href="/tech" className={buttonVariants({ size: 'sm', variant: 'secondary' })}>{tj('title')}</Link>} />;
    return <ErrorState error={job.error} onRetry={() => void job.refetch()} />;
  }
  const j = job.data;
  const cancelled = j.status === 'cancelled';
  const cameras = cams.data?.items ?? [];
  const online = cameras.filter((c) => c.status === 'online').length;
  const meta = jobMeta(survey.data);
  return (
    <>
      <Breadcrumbs label={ts('breadcrumb')} items={[{ label: tj('title'), href: '/tech' }, { label: j.site_name, href: `/tech/jobs/${id}` }, { label: ts('steps.commissioning') }]} className="mb-2" />
      <PageHeader title={t('title')} description={[j.site_name, j.tenant_name].join(' · ')} meta={<><Badge tone={STATUS_TONE[j.status]}>{tt(`statuses.${j.status}`)}</Badge>{cameras.length ? <Badge tone={online === cameras.length ? 'success' : 'warning'}>{t('camerasOnline', { online, total: cameras.length })}</Badge> : null}</>} />
      <JobSteps jobId={id} current="commissioning" disabled={cancelled} />
      {cancelled ? <p role="alert" className="mb-4 rounded-lg border border-destructive/30 bg-destructive-muted px-3 py-2 text-[13px] text-destructive">{ts('reassigned')}</p> : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label={t('tabsLabel')} className="mb-4 max-w-full overflow-x-auto">
          <TabsTrigger value="connect">{t('tabs.connect')}</TabsTrigger>
          <TabsTrigger value="cameras" count={cameras.length || undefined}>{t('tabs.cameras')}</TabsTrigger>
          <TabsTrigger value="health">{t('tabs.health')}</TabsTrigger>
          <TabsTrigger value="handoff">{t('tabs.handoff')}</TabsTrigger>
        </TabsList>
        <TabsContent value="connect">
          <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-4 lg:grid-cols-2">
            <ConnectRecorder siteId={siteId} disabled={cancelled} defaultVendor={meta.dvr?.vendor} defaultHost={meta.dvr?.host} />
            <SpeedTest cameras={cameras.length || meta.dvr?.channels || 4} initial={survey.data?.upload_mbps != null ? { up: survey.data.upload_mbps, jitter: survey.data.jitter_ms ?? undefined } : undefined} />
          </div>
        </TabsContent>
        <TabsContent value="cameras">
          {cams.isPending ? <Skeleton className="h-64 rounded-xl" /> : cams.error ? <ErrorState error={cams.error} onRetry={() => void cams.refetch()} /> : cameras.length === 0 ? (
            <EmptyState icon={<CameraIcon />} title={t('cameras.none')} description={t('cameras.noneHint')} action={<Button size="sm" variant="secondary" onClick={() => setTab('connect')}>{t('tabs.connect')}</Button>} />
          ) : <CameraList jobId={id} siteId={siteId} cameras={cameras} disabled={cancelled} />}
        </TabsContent>
        <TabsContent value="health"><RecorderCheck siteId={siteId} /></TabsContent>
        <TabsContent value="handoff">
          {survey.data ? <Handoff jobId={id} survey={survey.data} cameras={cameras} disabled={cancelled} /> : survey.error ? <ErrorState error={survey.error} onRetry={() => void survey.refetch()} /> : <Skeleton className="h-48 rounded-xl" />}
        </TabsContent>
      </Tabs>
    </>
  );
}

/** Discover RTSP hosts on the LAN, then test credentials. Passwords are sent once and never kept on the phone. */
function ConnectRecorder({ siteId, disabled, defaultVendor, defaultHost }: { siteId: string; disabled: boolean; defaultVendor?: string; defaultHost?: string }) {
  const t = useTranslations('commissioning');
  const tv = useTranslations('survey');
  const errMsg = useErrorMessage();
  const [cidr, setCidr] = useState('');
  const [authFails, setAuthFails] = useState(0);
  const [confirmed, setConfirmed] = useState(false);
  const vendor = (VENDORS as readonly string[]).includes(defaultVendor ?? '') ? (defaultVendor as RecorderTestValues['vendor']) : 'hikvision';
  const form = useForm<z.input<typeof recorderTestSchema>, unknown, RecorderTestValues>({ resolver: zodResolver(recorderTestSchema), defaultValues: { vendor, host: defaultHost ?? '', rtsp_port: 554, username: 'admin', password: '' } });
  const discover = useMutation({
    mutationFn: () => post('/recorders/discover', { body: { site_id: siteId, ...(cidr.trim() ? { cidr: cidr.trim() } : {}) } as never }),
    onError: (e) => toast.error(errMsg(e)),
  });
  const test = useMutation({
    mutationFn: (v: RecorderTestValues) => post('/recorders/test', { body: { site_id: siteId, vendor: v.vendor, host: v.host, rtsp_port: v.rtsp_port, username: v.username, password: v.password } }),
    onSuccess: (r) => {
      form.setValue('password', '');
      if (r.error_code === 'auth_failed') setAuthFails((n) => n + 1);
      else if (r.ok) { setAuthFails(0); setConfirmed(false); }
    },
    onError: (e) => toast.error(errMsg(e)),
  });
  const cidrBad = cidr.trim() !== '' && !PRIVATE_CIDR.test(cidr.trim());
  const blocked = authFails >= 3 && !confirmed;
  const r = test.data;
  const fe = form.formState.errors;
  return (
    <Card>
      <CardHeader title={t('connect.title')} description={t('connect.hint')} icon={<PlugZap />} />
      <CardContent className="grid gap-4">
        <div className="grid gap-2 rounded-lg border border-border p-3">
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('connect.cidr')} hint={t('connect.cidrHint')} error={cidrBad ? t('connect.cidrBad') : undefined} className="min-w-40 flex-1">
              {(p) => <Input {...p} value={cidr} placeholder="192.168.1.0/24" inputMode="decimal" onChange={(e) => setCidr(e.target.value)} />}
            </Field>
            <Button size="sm" variant="secondary" loading={discover.isPending} disabled={disabled || cidrBad || !siteId} onClick={() => discover.mutate()} data-testid="discover"><Radar aria-hidden /> {t('connect.scan')}</Button>
          </div>
          {discover.data ? (
            discover.data.found.length === 0 ? <p className="text-xs text-muted-foreground">{t('connect.noneFound', { scanned: discover.data.scanned })}</p> : (
              <ul className="grid gap-1.5" data-testid="discover-results" aria-label={t('connect.found')}>
                {discover.data.found.map((h) => (
                  <li key={`${h.host}:${h.port}`} className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-[13px]">
                    <span className="font-mono text-xs">{h.host}:{h.port}</span>
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{h.server ?? h.vendor_hint ?? '—'}</span>
                    <Button size="xs" variant="ghost" onClick={() => { form.setValue('host', h.host); form.setValue('rtsp_port', h.port); if (h.vendor_hint && (VENDORS as readonly string[]).includes(h.vendor_hint)) form.setValue('vendor', h.vendor_hint as RecorderTestValues['vendor']); }}>{t('connect.use')}</Button>
                  </li>
                ))}
              </ul>
            )
          ) : null}
        </div>
        <form className="grid gap-3 sm:grid-cols-2" noValidate onSubmit={form.handleSubmit((v) => test.mutate(v))}>
          <Field label={tv('dvr.vendor')}>{(p) => <select {...p} {...form.register('vendor')} className={nativeSelect}>{VENDORS.map((v) => <option key={v} value={v}>{tv(`vendors.${v}`)}</option>)}</select>}</Field>
          <Field label={tv('dvr.host')} error={fe.host ? t('errors.host') : undefined}>{(p) => <Input {...p} {...form.register('host')} inputMode="decimal" autoComplete="off" spellCheck={false} />}</Field>
          <Field label={t('connect.port')} error={fe.rtsp_port ? t('errors.port') : undefined}>{(p) => <Input {...p} {...form.register('rtsp_port')} inputMode="numeric" />}</Field>
          <Field label={t('connect.username')} error={fe.username ? t('errors.required') : undefined}>{(p) => <Input {...p} {...form.register('username')} autoComplete="off" />}</Field>
          <Field label={t('connect.password')} hint={t('connect.passwordHint')} error={fe.password ? t('errors.required') : undefined} className="sm:col-span-2">{(p) => <Input {...p} {...form.register('password')} type="password" autoComplete="new-password" />}</Field>
          {authFails >= 2 ? (
            <div role="alert" data-testid="lockout-warning" className="grid gap-2 rounded-md border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning sm:col-span-2">
              <p className="flex items-start gap-1.5"><ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden /> {t('connect.lockout', { count: authFails })}</p>
              {authFails >= 3 ? <label className="flex items-center gap-2 text-foreground"><Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} /> {t('connect.lockoutConfirm')}</label> : null}
            </div>
          ) : null}
          <div className="sm:col-span-2">
            <Button type="submit" size="sm" loading={test.isPending} disabled={disabled || blocked || !siteId} data-testid="recorder-test">{t('connect.test')}</Button>
          </div>
        </form>
        {r ? (
          <div role="status" data-testid="recorder-result" className={cn('grid gap-2 rounded-lg border px-3 py-2.5 text-[13px]', r.ok ? 'border-success/30 bg-success-bg' : 'border-destructive/30 bg-destructive-muted')}>
            <p className={cn('flex items-center gap-1.5 font-medium', r.ok ? 'text-success' : 'text-destructive')}>
              {r.ok ? <CheckCircle2 className="size-4" aria-hidden /> : <AlertTriangle className="size-4" aria-hidden />}
              {r.ok ? t('connect.ok', { channels: r.channels_detected ?? 0 }) : t(`connect.fail.${r.error_code ?? 'other'}`)}
            </p>
            {r.ok ? <DefinitionList items={[{ label: t('connect.model'), value: r.result.server ?? '—' }, { label: t('connect.codec'), value: [r.codec, r.resolution].filter(Boolean).join(' · ') || '—' }, { label: t('connect.latency'), value: r.latency_ms != null ? `${r.latency_ms} ms` : '—' }, { label: t('connect.substream'), value: r.substream_ok ? t('yes') : t('no') }]} /> : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function CameraList({ jobId, siteId, cameras, disabled }: { jobId: string; siteId: string; cameras: Camera[]; disabled: boolean }) {
  const t = useTranslations('commissioning');
  const [snap, setSnap] = useState<Camera | null>(null);
  return (
    <>
      <ul className="grid gap-3 md:grid-cols-2" data-testid="camera-list">
        {[...cameras].sort((a, b) => (a.channel ?? 0) - (b.channel ?? 0)).map((c) => <CameraRow key={c.id} cam={c} siteId={siteId} jobId={jobId} disabled={disabled} onSnapshot={() => setSnap(c)} />)}
      </ul>
      <Sheet open={!!snap} onOpenChange={(o) => !o && setSnap(null)}>
        {snap ? <SheetContent title={t('snapshot.title', { name: snap.name ?? '' })} description={t('snapshot.hint')}><SheetBody><Snapshot cam={snap} jobId={jobId} /></SheetBody></SheetContent> : null}
      </Sheet>
    </>
  );
}

function CameraRow({ cam, siteId, jobId, disabled, onSnapshot }: { cam: Camera; siteId: string; jobId: string; disabled: boolean; onSnapshot: () => void }) {
  const t = useTranslations('commissioning');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(cam.name ?? '');
  const key = ['tech', 'cameras', siteId];
  const update = useMutation({
    mutationFn: (body: { name?: string; analysis_enabled?: boolean }) => patch('/cameras/{id}', { params: { id: cam.id ?? '' }, body }),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<{ items: Camera[] }>(key);
      if (prev) qc.setQueryData(key, { ...prev, items: prev.items.map((x) => (x.id === cam.id ? { ...x, ...body } : x)) });
      return { prev };
    },
    onError: (e, _b, ctx) => { if (ctx?.prev) qc.setQueryData(key, ctx.prev); toast.error(errMsg(e)); },
    onSuccess: () => toast.success(t('cameras.saved')),
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });
  const reconnect = useMutation({
    mutationFn: () => post('/cameras/{id}/reconnect', { params: { id: cam.id ?? '' } }),
    onSuccess: () => toast.success(t('cameras.reconnecting', { name: cam.name ?? '' })),
    onError: (e) => toast.error(e instanceof ApiError && e.status === 429 ? t('cameras.tooSoon') : errMsg(e)),
  });
  const status = cam.status ?? 'pending';
  return (
    <li data-testid="camera-row" className="grid gap-3 rounded-xl border border-border bg-surface p-3.5">
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-2 font-mono text-xs text-muted-foreground" aria-label={t('cameras.channel', { n: cam.channel ?? 0 })}>{String(cam.channel ?? 0).padStart(2, '0')}</span>
        <div className="min-w-0 flex-1">
          {editing ? (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim().length >= 2) { update.mutate({ name: name.trim() }); setEditing(false); } }}>
              <Input aria-label={t('cameras.name')} value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} className="h-8" />
              <Button type="submit" size="xs" disabled={name.trim().length < 2}>{t('cameras.saveName')}</Button>
            </form>
          ) : (
            <p className="flex items-center gap-1.5 text-[13px] font-medium break-words">
              {cam.name}
              {!disabled ? <button type="button" className="text-faint hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring" aria-label={t('cameras.rename', { name: cam.name ?? '' })} onClick={() => setEditing(true)}><Pencil className="size-3.5" aria-hidden /></button> : null}
            </p>
          )}
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1"><StatusDot tone={CAMERA_TONE[status] ?? 'idle'} /> {t(`cameras.status.${CAMERA_TONE[status] ? status : 'pending'}`)}</span>
            {cam.resolution ? <span>{cam.resolution}</span> : null}
            {cam.codec ? <span className="uppercase">{cam.codec}</span> : null}
            {cam.last_frame_at ? <span>· <Time value={cam.last_frame_at} mode="relative" /></span> : null}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="xs" variant="secondary" onClick={onSnapshot} data-testid="camera-snapshot"><ImageIcon aria-hidden /> {t('cameras.snapshot')}</Button>
        <Button size="xs" variant="ghost" loading={reconnect.isPending} disabled={disabled} onClick={() => reconnect.mutate()}><RefreshCw aria-hidden /> {t('cameras.reconnect')}</Button>
        <Link href={`/tech/jobs/${jobId}/placement?camera=${cam.id}`} className={buttonVariants({ size: 'xs', variant: 'ghost' })}><Target aria-hidden /> {t('cameras.score')}</Link>
        <label className="ms-auto flex items-center gap-2 text-xs text-muted-foreground">
          <Switch checked={cam.analysis_enabled === true} disabled={disabled} onCheckedChange={(v) => update.mutate({ analysis_enabled: v })} aria-label={t('cameras.analysisFor', { name: cam.name ?? '' })} />
          {t('cameras.analysis')}
        </label>
      </div>
    </li>
  );
}

/** Live frame for stream test; 503 when the camera has no live stream. Expires after two minutes. */
function Snapshot({ cam, jobId }: { cam: Camera; jobId: string }) {
  const t = useTranslations('commissioning');
  const q = useQuery({ queryKey: ['tech', 'snapshot', cam.id], queryFn: () => get('/cameras/{id}/snapshot', { params: { id: cam.id ?? '' } }), retry: false, gcTime: 0 });
  if (q.isPending) return <Skeleton className="aspect-video w-full rounded-lg" />;
  if (q.error) {
    const offline = q.error instanceof ApiError && q.error.status === 503;
    return offline ? (
      <div role="alert" data-testid="snapshot-offline" className="grid gap-2 rounded-lg border border-destructive/30 bg-destructive-muted p-4 text-[13px] text-destructive">
        <p className="font-medium">{t('snapshot.offline')}</p>
        <p className="text-xs">{t('snapshot.offlineHint')}</p>
        <Button size="xs" variant="secondary" className="justify-self-start" onClick={() => void q.refetch()}>{t('snapshot.retry')}</Button>
      </div>
    ) : <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />;
  }
  return (
    <div className="grid gap-3">
      {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed frame URL */}
      <img src={q.data.url} alt={t('snapshot.alt', { name: cam.name ?? '' })} data-testid="snapshot-image" className="aspect-video w-full rounded-lg border border-border bg-black object-contain" />
      <p className="text-xs text-muted-foreground">{t('snapshot.captured')} <Time value={q.data.captured_at} mode="time" /> · {t('snapshot.expires')} <Time value={q.data.expires_at} mode="time" /></p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" loading={q.isFetching} onClick={() => void q.refetch()}><RefreshCw aria-hidden /> {t('snapshot.refresh')}</Button>
        <Link href={`/tech/jobs/${jobId}/placement?camera=${cam.id}`} className={buttonVariants({ size: 'sm' })}><Target aria-hidden /> {t('cameras.score')}</Link>
      </div>
    </div>
  );
}

/** BL-02 recorder health (camera:read; technicians are job-scoped). If the gateway refuses it, degrade to a hand-off note. */
function RecorderCheck({ siteId }: { siteId: string }) {
  const t = useTranslations('commissioning');
  const locale = useLocale();
  const recs = useQuery({ queryKey: ['tech', 'recorders', siteId], queryFn: () => get('/recorders', { query: { site_id: siteId } }), enabled: !!siteId });
  const ids = (recs.data?.items ?? []).map((r) => r.id ?? '').filter(Boolean);
  const health = useQueries({ queries: ids.map((rid) => ({ queryKey: ['recorders', rid, 'health'], queryFn: () => get('/recorders/{id}/health', { params: { id: rid } }), retry: false })) });
  if (recs.isPending) return <Skeleton className="h-48 rounded-xl" />;
  if (recs.error) return <ErrorState error={recs.error} onRetry={() => void recs.refetch()} />;
  if (!ids.length) return <EmptyState icon={<HardDrive />} title={t('health.none')} description={t('health.noneHint')} />;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
      {(recs.data?.items ?? []).map((r, i) => {
        const h = health[i];
        return (
          <Card key={r.id} data-testid="recorder-health">
            <CardHeader title={r.name ?? r.model ?? ''} description={[r.vendor, r.model].filter(Boolean).join(' · ')} icon={<HardDrive />} actions={h?.data ? <Badge size="sm" tone={h.data.status === 'ok' ? 'success' : h.data.status === 'critical' ? 'danger' : h.data.status === 'warning' ? 'warning' : 'neutral'}>{t(`health.status.${h.data.status}`)}</Badge> : null} />
            <CardContent className="grid gap-2.5 text-xs">
              {!h || h.isPending ? <Skeleton className="h-16" /> : forbidden(h.error) ? (
                <p role="note" data-testid="health-restricted" className="rounded-md bg-surface-2 px-3 py-2 text-muted-foreground">{t('health.restricted')}</p>
              ) : h.error ? <ErrorState error={h.error} onRetry={() => void h.refetch()} compact /> : h.data ? (
                <>
                  {h.data.hdds.map((d) => <Progress key={d.slot} value={d.capacity_gb - d.free_gb} max={Math.max(1, d.capacity_gb)} label={t('health.hdd', { slot: d.slot, free: d.free_gb })} tone={d.status === 'ok' ? 'brand' : 'danger'} />)}
                  <p className={cn(Math.abs(h.data.clock_drift_s ?? 0) > 120 ? 'text-warning' : 'text-muted-foreground')}>{h.data.clock_drift_s == null ? t('health.driftUnknown') : t('health.drift', { s: h.data.clock_drift_s })}</p>
                  <ul className="flex flex-wrap gap-1.5" aria-label={t('health.channels')}>
                    {h.data.channels.map((c) => <li key={c.channel}><Badge size="sm" tone={c.recording ? ((c.coverage_pct_24h ?? 0) >= 99 ? 'success' : 'warning') : 'danger'}>{t('health.channel', { n: c.channel, pct: c.coverage_pct_24h ?? 0 })}</Badge></li>)}
                  </ul>
                  {h.data.issues.map((x, k) => <p key={k} className="rounded-md bg-warning-bg px-2.5 py-1.5 text-warning">{pickLocale(x.fix, locale)}</p>)}
                </>
              ) : null}
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

/** Zone-sketch hand-off: the technician marks which views need zones and leaves notes; ops draw the zones in the zone editor. */
function Handoff({ jobId, survey, cameras, disabled }: { jobId: string; survey: SiteSurvey; cameras: Camera[]; disabled: boolean }) {
  const t = useTranslations('commissioning');
  const save = useSaveSurvey(jobId, { silent: true });
  const existing = (survey.checklist && typeof survey.checklist === 'object' && !Array.isArray(survey.checklist) ? (survey.checklist as Record<string, unknown>).handoff : null) as { cameras?: string[]; notes?: string; at?: string } | null;
  const [picked, setPicked] = useState<string[]>(existing?.cameras ?? []);
  const [notes, setNotes] = useState(existing?.notes ?? '');
  return (
    <Card>
      <CardHeader title={t('handoff.title')} description={t('handoff.hint')} icon={<Send />} actions={existing?.at ? <Badge tone="success" data-testid="handoff-sent">{t('handoff.sent')}</Badge> : null} />
      <CardContent className="grid gap-3">
        {cameras.length ? (
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">{t('handoff.cameras')}</legend>
            {cameras.map((c) => (
              <label key={c.id} className="flex items-center gap-2 text-[13px]">
                <Checkbox checked={picked.includes(c.id ?? '')} disabled={disabled} onCheckedChange={(v) => setPicked((p) => (v === true ? [...p, c.id ?? ''] : p.filter((x) => x !== c.id)))} />
                <span className="min-w-0 truncate">{c.name}</span>
              </label>
            ))}
          </fieldset>
        ) : <p className="text-[13px] text-muted-foreground">{t('cameras.none')}</p>}
        <Field label={t('handoff.notes')} hint={t('handoff.notesHint')}>{(p) => <Textarea {...p} rows={4} maxLength={1000} value={notes} disabled={disabled} onChange={(e) => setNotes(e.target.value)} />}</Field>
        {existing?.at ? <p className="text-xs text-muted-foreground">{t('handoff.sentAt')} <Time value={existing.at} /></p> : null}
      </CardContent>
      <CardFooter>
        <Button size="sm" disabled={disabled || (!picked.length && !notes.trim())} loading={save.isPending} data-testid="handoff-send" onClick={() => save.mutate({ body: { checklist: withMeta(survey, { handoff: { cameras: picked, notes: notes.trim(), at: new Date().toISOString() } }) }, label: t('handoff.title') }, { onSuccess: () => toast.success(t('handoff.done')) })}>
          <Send aria-hidden /> {existing?.at ? t('handoff.resend') : t('handoff.send')}
        </Button>
      </CardFooter>
    </Card>
  );
}
