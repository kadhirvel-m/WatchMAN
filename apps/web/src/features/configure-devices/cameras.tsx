'use client';
/**
 * Cameras: list (grid of live tiles or data grid with facets, bulk analysis on/off, CSV), camera detail
 * (snapshot, reconnect with 429 cooldown, settings with If-Match / 412, active snoozes BL-04, image quality
 * BL-20, audio events BL-39, setup links) and connection diagnostics (step checks, bandwidth meter and
 * budget mode BL-21, image-quality metrics, fixes).
 */
import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import {
  Activity, BellOff, Camera, ChevronRight, CircleCheck, CircleX, EyeOff, Gauge, LayoutGrid, List, Loader2, Mic, Plus, Power, PowerOff, RefreshCw, ScanEye, Shapes, ShieldCheck, Sparkles, Stethoscope, Wand2,
} from 'lucide-react';
import { ApiError, del, patch, post, put } from '@/lib/api/client';
import { asRecord, bodyObject } from '@/lib/api/json';
import { cn } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Banner } from '@/components/ds/banner';
import { Button } from '@/components/ds/button';
import { Switch } from '@/components/ds/controls';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from '@/components/ds/data-grid';
import { Field, Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { SegmentedControl, Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { LiveSnapshot } from '@/features/cameras/live-snapshot';
import { useBandwidth, useCamera, useCameraHealth, useCameraList, useQuality, useRecorder, useSiteList, useSnoozes } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, ifMatch, isConflict, KeyValues, LinkButton, PageSkeleton, Section, StatusBadge, useUrlTab, useWriteAccess, WriteGuard } from '@/features/configure-shared/ui';

const CAMERA_KINDS = ['general', 'entrance', 'counter_overhead', 'safe', 'anpr', 'dock', 'gate', 'perimeter', 'workshop', 'ptz'] as const;
type Cam = NonNullable<ReturnType<typeof useCamera>['data']>;

function useCamStatus() {
  const t = useTranslations('cameraStatus');
  return (s: string | null | undefined) => (t.has(s ?? '') ? t(s ?? '') : (s ?? '—'));
}

// ---------------------------------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------------------------------
interface Row {
  id: string;
  name: string;
  site: string;
  siteId: string;
  status: string;
  kind: string;
  analysis: boolean;
  fps: number | null;
  kbps: number | null;
  lastFrame: string | null;
  reason: string;
  cam: Cam;
}

export function CamerasList() {
  const t = useTranslations('cameraSetup');
  const tcam = useTranslations('cameras');
  const tc = useTranslations('cfgCommon');
  const status = useCamStatus();
  const router = useRouter();
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const { can } = useMe();
  const access = useWriteAccess('cameras:write');
  const cams = useCameraList();
  const sites = useSiteList();
  const health = useCameraHealth();
  const [view, setView] = useState<'grid' | 'table'>('grid');
  const [site, setSite] = useState<string>('all');
  const [st, setSt] = useState<string>('all');
  useEffect(() => {
    try {
      const v = localStorage.getItem('wm.cameras.view');
      // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate the saved view after mount (localStorage is client-only)
      if (v === 'grid' || v === 'table') setView(v);
    } catch { /* ignore */ }
  }, []);
  const changeView = (v: 'grid' | 'table') => {
    setView(v);
    try { localStorage.setItem('wm.cameras.view', v); } catch { /* ignore */ }
  };
  const rows = useMemo<Row[]>(() => (cams.data ?? []).map((c) => {
    const h = health.data?.find((x) => x.camera_id === c.id);
    return { id: c.id ?? '', name: c.name ?? '', site: sites.data?.find((s) => s.id === c.site_id)?.name ?? '—', siteId: c.site_id ?? '', status: c.status ?? 'unknown', kind: c.kind ?? 'general', analysis: c.analysis_enabled ?? false, fps: h?.fps_in ?? null, kbps: h?.bitrate_kbps ?? null, lastFrame: c.last_frame_at ?? null, reason: c.status_reason ?? '', cam: c };
  }), [cams.data, health.data, sites.data]);
  const filtered = rows.filter((r) => (site === 'all' || r.siteId === site) && (st === 'all' || r.status === st));

  const bulk = useMutation({
    mutationFn: async ({ sel, on }: { sel: Row[]; on: boolean }) => {
      const failed: string[] = [];
      for (const r of sel) {
        try { await patch('/cameras/{id}', { params: { id: r.id }, body: { analysis_enabled: on }, headers: ifMatch(r.cam.config_version) }); } catch (e) { failed.push(`${r.name}: ${errMsg(e)}`); }
      }
      return { n: sel.length - failed.length, failed };
    },
    onSuccess: (r, v) => {
      void qc.invalidateQueries({ queryKey: ['cameras'] });
      if (r.failed.length) toast.error(t('bulkPartial', { failed: r.failed.length }));
      else toast.success(v.on ? t('bulkOn', { count: r.n }) : t('bulkOff', { count: r.n }));
    },
  });

  const helper = useMemo(() => gridColumnHelper<Row>(), []);
  const columns = useMemo(() => [
    helper.accessor('name', { id: 'name', cell: (c) => <Link href={`/cameras/${c.row.original.id}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{c.getValue()}</Link> }),
    helper.accessor('status', { id: 'status', filterFn: 'inSet', cell: (c) => <StatusBadge status={c.getValue()} label={status(c.getValue())} size="sm" /> }),
    helper.accessor('site', { id: 'site', filterFn: 'inSet' }),
    helper.accessor('kind', { id: 'kind', filterFn: 'inSet', cell: (c) => t(`kinds.${c.getValue()}`) }),
    helper.accessor('analysis', { id: 'analysis', cell: (c) => <Badge tone={c.getValue() ? 'success' : 'neutral'} size="sm">{c.getValue() ? tc('enabled') : tc('disabled')}</Badge> }),
    helper.accessor('fps', { id: 'fps', cell: (c) => <span className="tabular text-xs">{c.getValue() != null ? c.getValue()!.toFixed(1) : '—'}</span> }),
    helper.accessor('kbps', { id: 'kbps', cell: (c) => <span className="tabular text-xs">{c.getValue() ?? '—'}</span> }),
    helper.accessor('lastFrame', { id: 'lastFrame', cell: (c) => <Time value={c.getValue()} mode="relative" className="text-xs text-muted-foreground" /> }),
  ], [helper, t, tc, status]);
  const info: Record<string, GridColumnInfo<Row>> = {
    name: { label: tc('name'), pinned: true }, status: { label: tc('status') }, site: { label: tc('site') }, kind: { label: t('cols.kind') },
    analysis: { label: t('cols.analysis'), csv: (r) => (r.analysis ? 'on' : 'off') }, fps: { label: 'FPS', align: 'end' }, kbps: { label: 'kbps', align: 'end' }, lastFrame: { label: tcam('lastFrame'), align: 'end' },
  };
  const counts = { online: rows.filter((r) => r.status === 'online').length, attention: rows.filter((r) => r.status !== 'online').length, analysed: rows.filter((r) => r.analysis).length };

  return (
    <>
      <PageHeader
        title={tcam('title')}
        description={t('listSubtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <LinkButton href="/recorders" variant="ghost">{t('recorders')}</LinkButton>
            <WriteGuard reason={access.reason}>{(d) => (d ? <Button disabled><Plus aria-hidden />{tcam('addDvr')}</Button> : <LinkButton href="/cameras/new" variant="primary" size="md"><Plus aria-hidden />{tcam('addDvr')}</LinkButton>)}</WriteGuard>
          </div>
        }
      />
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t('kpi.total')} value={rows.length} icon={<Camera />} loading={cams.isPending} />
        <Stat label={t('kpi.online')} value={counts.online} icon={<CircleCheck />} loading={cams.isPending} emphasis="good" />
        <Stat label={t('kpi.attention')} value={counts.attention} icon={<CircleX />} loading={cams.isPending} emphasis={counts.attention ? 'warning' : undefined} />
        <Stat label={t('kpi.analysed')} value={`${counts.analysed}/${rows.length}`} icon={<Sparkles />} loading={cams.isPending} />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SegmentedControl value={view} onValueChange={changeView} label={t('view')} options={[{ value: 'grid', label: t('grid'), icon: <LayoutGrid aria-hidden /> }, { value: 'table', label: t('table'), icon: <List aria-hidden /> }]} />
        {view === 'grid' ? (
          <>
            <Select label={tcam('site')} value={site} onValueChange={setSite} options={[{ value: 'all', label: tcam('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id!, label: s.name ?? '' }))]} size="sm" className="min-w-40" />
            <div className="scrollbar-none flex gap-1 overflow-x-auto" role="group" aria-label={tcam('status')}>
              {['all', 'online', 'degraded', 'offline', 'tampered'].map((s) => (
                <Button key={s} size="xs" variant={st === s ? 'secondary' : 'ghost'} aria-pressed={st === s} onClick={() => setSt(s)}>
                  {s === 'all' ? tcam('allStatuses') : status(s)}
                  <span className="tabular text-faint">{s === 'all' ? rows.length : rows.filter((r) => r.status === s).length}</span>
                </Button>
              ))}
            </div>
          </>
        ) : null}
      </div>
      {view === 'grid' ? (
        cams.isPending ? <SkeletonRows rows={6} /> : cams.error ? <ErrorState error={cams.error} onRetry={() => void cams.refetch()} /> : !filtered.length ? (
          <EmptyState icon={<Camera />} title={rows.length ? t('noMatch') : tcam('empty')} description={rows.length ? undefined : tcam('emptyHint')} action={rows.length ? <Button size="sm" variant="secondary" onClick={() => { setSite('all'); setSt('all'); }}>{tc('clearFilters')}</Button> : undefined} />
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4" data-testid="camera-grid">
            {filtered.map((r) => (
              <li key={r.id} className="overflow-hidden rounded-xl border border-border bg-surface shadow-card">
                <Link href={`/cameras/${r.id}`} className="block outline-none focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring">
                  {can('cameras:live') ? <LiveSnapshot cameraId={r.id} alt={tcam('snapshotAlt', { name: r.name })} className="rounded-none" intervalMs={10_000} /> : <div className="grid aspect-video place-items-center bg-surface-2 text-faint"><EyeOff className="size-5" aria-hidden /></div>}
                  <div className="grid gap-1 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-[13px] font-medium">{r.name}</span>
                      <StatusBadge status={r.status} label={status(r.status)} size="sm" />
                    </div>
                    <p className="truncate text-xs text-muted-foreground">{r.site} · {tcam('channel', { n: r.cam.channel ?? 0 })}{r.fps != null ? ` · ${r.fps.toFixed(1)} fps` : ''}{!r.analysis ? ` · ${t('analysisOff')}` : ''}</p>
                    {r.reason ? <p className="truncate text-xs text-warning">{r.reason}</p> : null}
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        )
      ) : (
        <DataGrid
          data={rows}
          columns={columns}
          info={info}
          getRowId={(r) => r.id}
          label={tcam('title')}
          urlKey="cams"
          csvName="cameras"
          loading={cams.isPending}
          error={cams.error}
          onRetry={() => void cams.refetch()}
          emptyTitle={tcam('empty')}
          searchPlaceholder={t('search')}
          onRowClick={(r) => router.push(`/cameras/${r.id}`)}
          mode={rows.length > 50 ? 'virtual' : 'paged'}
          facets={[
            { columnId: 'status', label: tc('status'), options: [...new Set(rows.map((r) => r.status))].map((s) => ({ value: s, label: status(s) })) },
            { columnId: 'site', label: tc('site'), options: [...new Set(rows.map((r) => r.site))].map((s) => ({ value: s, label: s })) },
            { columnId: 'kind', label: t('cols.kind'), options: [...new Set(rows.map((r) => r.kind))].map((s) => ({ value: s, label: t(`kinds.${s}`) })) },
          ]}
          bulkActions={access.allowed ? (sel, clear) => (
            <>
              <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ sel, on: true }, { onSuccess: clear })}><Power aria-hidden />{t('enableAnalysis')}</Button>
              <Button size="sm" variant="secondary" loading={bulk.isPending} onClick={() => bulk.mutate({ sel, on: false }, { onSuccess: clear })}><PowerOff aria-hidden />{t('disableAnalysis')}</Button>
            </>
          ) : undefined}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------------------------------
const TABS = ['overview', 'settings', 'snoozes'] as const;

export function CameraDetailV2({ id }: { id: string }) {
  const t = useTranslations('cameraSetup');
  const tcam = useTranslations('cameras');
  const status = useCamStatus();
  const q = useCamera(id);
  const snoozes = useSnoozes({ camera_id: id });
  const [tab, setTab] = useUrlTab(TABS, 'overview');
  useCrumb(q.data?.name ?? null);
  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const c = q.data;
  return (
    <>
      <BackLink href="/cameras" label={tcam('back')} />
      <PageHeader
        title={c.name ?? ''}
        meta={<div className="flex flex-wrap gap-1.5"><StatusBadge status={c.status} label={status(c.status)} size="sm" /><Badge tone="outline" size="sm">{t(`kinds.${c.kind ?? 'general'}`)}</Badge>{!c.analysis_enabled ? <Badge tone="neutral" size="sm">{t('analysisOff')}</Badge> : null}</div>}
        actions={
          <div className="flex flex-wrap gap-2">
            <LinkButton href={`/cameras/${id}/zones`}><Shapes aria-hidden />{tcam('editZones')}</LinkButton>
            <LinkButton href={`/cameras/${id}/diagnostics`} variant="ghost"><Stethoscope aria-hidden />{t('diagnostics')}</LinkButton>
          </div>
        }
      />
      {c.status === 'tampered' ? <Banner kind="readonly" className="mb-4 rounded-lg border" data-testid="tampered">{t('tampered')}</Banner> : null}
      {snoozes.data?.length ? <Banner kind="info" className="mb-4 rounded-lg border" action={<Button size="xs" variant="ghost" onClick={() => setTab('snoozes')}>{t('viewSnoozes')}</Button>}>{t('snoozedBanner', { count: snoozes.data.length })}</Banner> : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="settings">{t('tabs.settings')}</TabsTrigger>
          <TabsTrigger value="snoozes" count={snoozes.data?.length || undefined}>{t('tabs.snoozes')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><CamOverview c={c} /></TabsContent>
        <TabsContent value="settings"><CamSettings key={c.config_version ?? 0} c={c} reload={() => void q.refetch()} /></TabsContent>
        <TabsContent value="snoozes"><CamSnoozes id={id} /></TabsContent>
      </Tabs>
    </>
  );
}

function CamOverview({ c }: { c: Cam }) {
  const t = useTranslations('cameraSetup');
  const tcam = useTranslations('cameras');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const { can } = useMe();
  const sites = useSiteList();
  const rec = useRecorder(c.recorder_id ?? '');
  const health = useCameraHealth(c.site_id ?? undefined);
  const quality = useQuality(c.site_id ?? undefined);
  const h = health.data?.find((x) => x.camera_id === c.id);
  const ql = quality.data?.cameras.find((x) => x.camera_id === c.id);
  const [cooldown, setCooldown] = useState(0);
  useEffect(() => {
    if (cooldown <= 0) return;
    const tm = setTimeout(() => setCooldown((x) => x - 1), 1000);
    return () => clearTimeout(tm);
  }, [cooldown]);
  const reconnect = useMutation({
    mutationFn: () => post('/cameras/{id}/reconnect', { params: { id: c.id! } }),
    onSuccess: () => {
      toast.success(tcam('reconnectRequested'));
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['cameras'] }), 5000);
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 429) setCooldown(30);
      toast.error(errMsg(e));
    },
  });
  const links = [
    { href: `/cameras/${c.id}/zones`, icon: <Shapes />, key: 'zones' },
    { href: `/cameras/${c.id}/rules`, icon: <ShieldCheck />, key: 'rules' },
    { href: `/cameras/${c.id}/privacy`, icon: <EyeOff />, key: 'privacy' },
    { href: `/cameras/${c.id}/diagnostics`, icon: <Stethoscope />, key: 'diagnostics' },
  ];
  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="grid content-start gap-4 xl:col-span-2">
        <div className="overflow-hidden rounded-xl border border-border bg-black">
          {can('cameras:live') ? <LiveSnapshot cameraId={c.id} alt={tcam('snapshotAlt', { name: c.name ?? '' })} intervalMs={5000} className="rounded-none" /> : <div className="grid aspect-video place-items-center text-faint"><EyeOff aria-hidden /></div>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {can('cameras:manage') ? (
            <Button variant="secondary" onClick={() => reconnect.mutate()} loading={reconnect.isPending} disabled={cooldown > 0} data-testid="camera-reconnect">
              <RefreshCw aria-hidden />{cooldown > 0 ? t('retryIn', { s: cooldown }) : tcam('reconnect')}
            </Button>
          ) : null}
          <span className="text-xs text-muted-foreground">{tcam('lastFrame')}: <Time value={c.last_frame_at ?? null} mode="relative" /></span>
        </div>
        <ul className="grid gap-2 sm:grid-cols-2">
          {links.map((l) => (
            <li key={l.key}>
              <Link href={l.href} className="group flex items-center gap-3 rounded-lg border border-border bg-surface p-3 outline-none hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
                <span className="grid size-8 place-items-center rounded-md bg-accent text-primary [&_svg]:size-4" aria-hidden>{l.icon}</span>
                <span className="grid min-w-0 flex-1"><span className="text-[13px] font-medium">{t(`links.${l.key}.title`)}</span><span className="truncate text-xs text-muted-foreground">{t(`links.${l.key}.desc`)}</span></span>
                <ChevronRight className="size-4 text-faint rtl:rotate-180" aria-hidden />
              </Link>
            </li>
          ))}
        </ul>
      </div>
      <div className="grid content-start gap-4">
        <Section title={tcam('health')} icon={<Activity />}>
          <KeyValues items={[
            { label: tc('site'), value: sites.data?.find((s) => s.id === c.site_id)?.name ?? '—' },
            { label: t('recorder'), value: rec.data ? <Link href={`/recorders/${rec.data.id}`} className="underline">{rec.data.name}</Link> : '—' },
            { label: tcam('channel', { n: '' }).trim(), value: c.channel ?? '—' },
            { label: tcam('fps'), value: h?.fps_in != null ? h.fps_in.toFixed(1) : '—' },
            { label: tcam('bitrate'), value: h?.bitrate_kbps != null ? `${h.bitrate_kbps} kbps` : '—' },
            { label: tcam('stream'), value: c.use_main_stream ? tcam('streams.main') : tcam('streams.sub') },
            { label: t('resolution'), value: c.resolution ?? '—' },
            ...(c.status_reason ? [{ label: tcam('reason'), value: c.status_reason }] : []),
          ]} />
        </Section>
        <Section title={t('quality.title')} icon={<ScanEye />} actions={<LinkButton href="/image-quality" variant="ghost" size="xs">{tc('open')}</LinkButton>}>
          {quality.isPending ? <SkeletonRows rows={2} /> : ql ? (
            <div className="grid gap-2 text-[13px]">
              <div className="flex items-center justify-between"><span className="text-3xl font-semibold tabular">{ql.score != null ? Math.round(ql.score) : '—'}</span><StatusBadge status={ql.status} label={t(`quality.status.${ql.status}`)} size="sm" /></div>
              {ql.issues.length ? <ul className="flex flex-wrap gap-1">{ql.issues.map((i) => <Badge key={i} tone="warning" size="sm">{t.has(`quality.issues.${i}`) ? t(`quality.issues.${i}`) : i}</Badge>)}</ul> : <p className="text-xs text-muted-foreground">{t('quality.noIssues')}</p>}
            </div>
          ) : <p className="text-xs text-muted-foreground">{tc('notAvailable')}</p>}
        </Section>
      </div>
    </div>
  );
}

function CamSettings({ c, reload }: { c: Cam; reload: () => void }) {
  const t = useTranslations('cameraSetup');
  const tcam = useTranslations('cameras');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const access = useWriteAccess('cameras:write');
  const profiles = asRecord(c.profiles);
  const init = { name: c.name ?? '', kind: c.kind ?? 'general', analysis_enabled: c.analysis_enabled ?? false, analysis_fps: c.analysis_fps ?? 2, use_main_stream: c.use_main_stream ?? false, audio: profiles.audio_events === true, signage: profiles.audio_signage_ack === true };
  const [f, setF] = useState(init);
  const [conflict, setConflict] = useState(false);
  const [nameErr, setNameErr] = useState<string | null>(null);
  const dirty = JSON.stringify(f) !== JSON.stringify(init);
  const save = useMutation({
    mutationFn: () => patch('/cameras/{id}', { params: { id: c.id! }, headers: ifMatch(c.config_version), body: { name: f.name.trim(), kind: f.kind as (typeof CAMERA_KINDS)[number], analysis_enabled: f.analysis_enabled, analysis_fps: f.analysis_fps, use_main_stream: f.use_main_stream, profiles: bodyObject({ ...profiles, audio_events: f.audio, audio_signage_ack: f.signage }) } }),
    onMutate: async () => {
      await qc.cancelQueries({ queryKey: ['cameras', 'one', c.id] });
      const prev = qc.getQueryData(['cameras', 'one', c.id]);
      qc.setQueryData(['cameras', 'one', c.id], { ...c, ...f, name: f.name.trim() });
      return { prev };
    },
    onSuccess: () => toast.success(t('saved')),
    onError: (e, _v, ctx) => {
      qc.setQueryData(['cameras', 'one', c.id], ctx?.prev);
      if (e instanceof ApiError && e.status === 409) return setNameErr(t('nameTaken'));
      if (isConflict(e)) return setConflict(true);
      toast.error(errMsg(e));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ['cameras'] }),
  });
  const dis = !access.allowed;
  return (
    <div className="grid max-w-3xl gap-4">
      <AccessBanner reason={access.reason} className="mb-0" />
      {conflict ? <ConflictNotice className="mb-0" onReload={() => { setConflict(false); reload(); }} /> : null}
      <Section title={t('settings')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={tc('name')} error={!f.name.trim() ? t('required') : (nameErr ?? undefined)}>{(p) => <Input {...p} value={f.name} disabled={dis} maxLength={120} onChange={(e) => { setF({ ...f, name: e.target.value }); setNameErr(null); }} />}</Field>
          <Field label={t('cols.kind')} hint={t('kindHint')}>{(p) => <Select id={p.id} value={f.kind} disabled={dis} onValueChange={(v) => setF({ ...f, kind: v })} options={CAMERA_KINDS.map((k) => ({ value: k, label: t(`kinds.${k}`) }))} className="w-full" />}</Field>
          <label className="flex items-start justify-between gap-3 text-[13px] sm:col-span-2"><span className="grid"><span className="font-medium">{tcam('analysis')}</span><span className="text-xs text-muted-foreground">{t('analysisHint')}</span></span><Switch checked={f.analysis_enabled} disabled={dis} onCheckedChange={(v) => setF({ ...f, analysis_enabled: v })} aria-label={tcam('analysis')} data-testid="analysis-toggle" /></label>
          <Field label={t('fps')} hint={t('fpsHint')}>{(p) => <Input {...p} type="number" min={0.5} max={15} step={0.5} value={f.analysis_fps} disabled={dis || !f.analysis_enabled} onChange={(e) => setF({ ...f, analysis_fps: Math.max(0.5, Math.min(15, Number(e.target.value) || 0.5)) })} />}</Field>
          <label className="flex items-start justify-between gap-3 text-[13px]"><span className="grid"><span className="font-medium">{tcam('streams.main')}</span><span className="text-xs text-muted-foreground">{t('mainHint')}</span></span><Switch checked={f.use_main_stream} disabled={dis} onCheckedChange={(v) => setF({ ...f, use_main_stream: v })} aria-label={tcam('streams.main')} /></label>
        </div>
      </Section>
      <Section title={t('audio.title')} description={t('audio.desc')} icon={<Mic />}>
        <div className="grid gap-3">
          <label className="flex items-center justify-between gap-3 text-[13px]"><span className="font-medium">{t('audio.toggle')}</span><Switch checked={f.audio} disabled={dis || !f.signage} onCheckedChange={(v) => setF({ ...f, audio: v })} aria-label={t('audio.toggle')} /></label>
          <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5 accent-[var(--primary)]" checked={f.signage} disabled={dis} onChange={(e) => setF({ ...f, signage: e.target.checked, audio: e.target.checked ? f.audio : false })} />{t('audio.signage')}</label>
          {!f.signage ? <p className="text-xs text-warning">{t('audio.needSignage')}</p> : null}
        </div>
      </Section>
      <div className="flex justify-end gap-2">
        <Button variant="ghost" disabled={!dirty} onClick={() => setF(init)}>{tc('discard')}</Button>
        <Button onClick={() => save.mutate()} loading={save.isPending} disabled={dis || !dirty || !f.name.trim()} data-testid="camera-save">{tc('saveChanges')}</Button>
      </div>
    </div>
  );
}

function CamSnoozes({ id }: { id: string }) {
  const t = useTranslations('cameraSetup');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const { can } = useMe();
  const q = useSnoozes({ camera_id: id });
  const cancel = useMutation({
    mutationFn: (sid: string) => del('/snoozes/{id}', { params: { id: sid } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['snoozes'] }); toast.success(t('snoozeCancelled')); },
    onError: (e) => toast.error(errMsg(e)),
  });
  if (q.isPending) return <SkeletonRows rows={3} />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data.length) return <EmptyState icon={<BellOff />} title={t('noSnoozes')} description={t('noSnoozesHint')} />;
  return (
    <Section title={t('snoozesTitle')} description={t('snoozesHint')} icon={<BellOff />}>
      <ul className="grid gap-2" data-testid="snoozes">
        {q.data.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3 text-[13px]">
            <span className="grid min-w-0 flex-1">
              <span className="font-medium">{s.rule_id ? t('snoozeRule', { rule: s.rule_id }) : t('snoozeCamera')}</span>
              <span className="text-xs text-muted-foreground">{t('snoozeBy', { name: s.set_by_name ?? '—', channel: t(`channels.${s.channel}`) })} · <Time value={s.created_at} mode="relative" /></span>
            </span>
            <Badge tone="info" size="sm">{t('until')} <Time value={s.expires_at} mode="time" /></Badge>
            {can('alerts:ack') ? <Button size="xs" variant="secondary" onClick={() => cancel.mutate(s.id)} loading={cancel.isPending && cancel.variables === s.id}>{t('cancelSnooze')}</Button> : null}
          </li>
        ))}
      </ul>
    </Section>
  );
}

// ---------------------------------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------------------------------
type Check = { key: string; state: 'ok' | 'warn' | 'fail' | 'skip' | 'run'; detail?: string };

export function CameraDiagnostics({ id }: { id: string }) {
  const t = useTranslations('diagnostics');
  const tc = useTranslations('cfgCommon');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const cam = useCamera(id);
  const c = cam.data;
  const rec = useRecorder(c?.recorder_id ?? '');
  const health = useCameraHealth(c?.site_id ?? undefined);
  const bw = useBandwidth(c?.site_id ?? '', !!c?.site_id);
  const quality = useQuality(c?.site_id ?? undefined, !!c?.site_id);
  const siteAccess = useWriteAccess('sites:write');
  const [checks, setChecks] = useState<Check[] | null>(null);
  useCrumb(c?.name ? t('crumb') : null);
  const h = health.data?.find((x) => x.camera_id === id);
  const ql = quality.data?.cameras.find((x) => x.camera_id === id);

  const run = useMutation({
    mutationFn: async () => {
      setChecks(['reach', 'auth', 'stream', 'frames', 'fps', 'clock'].map((key) => ({ key, state: 'run' })));
      let test: { ok?: boolean; error_code?: string | null; latency_ms?: number | null } = {};
      try {
        test = (await post('/recorders/test', { body: { ...(c?.recorder_id ? { recorder_id: c.recorder_id } : {}), ...(c?.channel ? { channel: c.channel } : {}) } })) as typeof test;
      } catch (e) {
        test = { ok: false, error_code: 'other' };
        void errMsg(e);
      }
      const fresh = (await health.refetch()).data?.find((x) => x.camera_id === id);
      const age = fresh?.last_frame_at ? (Date.now() - Date.parse(fresh.last_frame_at)) / 1000 : Infinity;
      const drift = Math.abs((rec.data?.clock_offset_ms ?? 0) / 1000);
      const reachFail = test.error_code === 'unreachable' || test.error_code === 'timeout';
      const out: Check[] = [
        { key: 'reach', state: reachFail ? 'fail' : 'ok', detail: test.latency_ms != null ? t('latency', { ms: test.latency_ms }) : undefined },
        { key: 'auth', state: reachFail ? 'skip' : test.error_code === 'auth_failed' ? 'fail' : 'ok' },
        { key: 'stream', state: test.ok ? 'ok' : reachFail || test.error_code === 'auth_failed' ? 'skip' : 'fail' },
        { key: 'frames', state: age < 30 ? 'ok' : age < 300 ? 'warn' : 'fail', detail: Number.isFinite(age) ? t('frameAge', { s: Math.round(age) }) : t('noFrames') },
        { key: 'fps', state: (fresh?.fps_in ?? 0) >= 2 ? 'ok' : (fresh?.fps_in ?? 0) > 0 ? 'warn' : 'fail', detail: fresh?.fps_in != null ? `${fresh.fps_in.toFixed(1)} fps` : undefined },
        { key: 'clock', state: drift < 60 ? 'ok' : 'warn', detail: t('drift', { s: Math.round(drift) }) },
      ];
      setChecks(out);
      return out;
    },
  });
  const setMode = useMutation({
    mutationFn: (mode: 'normal' | 'saver' | 'event_only') => put('/sites/{id}/bandwidth-mode', { params: { id: c!.site_id! }, body: { mode } }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['sites'] }); toast.success(t('modeChanged')); },
    onError: (e) => toast.error(errMsg(e)),
  });

  if (cam.isPending) return <PageSkeleton />;
  if (cam.error) return <ErrorState error={cam.error} onRetry={() => void cam.refetch()} />;
  const capKbps = (bw.data?.uplink_mbps_capacity ?? 0) * 1000;
  const nowKbps = bw.data?.uplink_kbps_now ?? 0;
  const camKbps = h?.bitrate_kbps ?? 0;
  const failing = (checks ?? []).filter((x) => x.state === 'fail' || x.state === 'warn');
  return (
    <>
      <BackLink href={`/cameras/${id}`} label={c?.name ?? ''} />
      <PageHeader title={t('title', { name: c?.name ?? '' })} description={t('subtitle')} actions={<Button onClick={() => run.mutate()} loading={run.isPending} data-testid="run-diagnostics"><Stethoscope aria-hidden />{checks ? t('rerun') : t('run')}</Button>} />
      <div className="grid gap-4 xl:grid-cols-3">
        <div className="grid content-start gap-4 xl:col-span-2">
          <Section title={t('checksTitle')} description={t('checksHint')} icon={<Stethoscope />}>
            {!checks ? (
              <EmptyState compact icon={<Wand2 />} title={t('notRun')} description={t('notRunHint')} action={<Button size="sm" onClick={() => run.mutate()}>{t('run')}</Button>} />
            ) : (
              <ol className="grid gap-2" data-testid="diag-checks" aria-live="polite">
                {checks.map((x, i) => (
                  <li key={x.key} className="flex items-center gap-3 rounded-lg border border-border p-2.5 text-[13px]">
                    <span className="grid size-6 place-items-center rounded-full bg-surface-2 text-[11px] tabular" aria-hidden>{i + 1}</span>
                    <span className="min-w-0 flex-1">{t(`checks.${x.key}`)}{x.detail ? <span className="text-xs text-muted-foreground"> · {x.detail}</span> : null}</span>
                    {x.state === 'run' ? <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label={tc('loading')} /> : <StatusBadge status={x.state === 'ok' ? 'ok' : x.state === 'warn' ? 'warning' : x.state === 'fail' ? 'failed' : 'unknown'} label={t(`state.${x.state}`)} size="sm" />}
                  </li>
                ))}
              </ol>
            )}
            {failing.length && !run.isPending ? (
              <div className="mt-4 grid gap-2 rounded-lg border border-warning/30 bg-warning-bg p-3 text-[13px]" role="status">
                <p className="font-medium text-warning">{t('fixesTitle')}</p>
                <ul className="list-disc ps-5 text-xs">{failing.map((x) => <li key={x.key}>{t(`fixes.${x.key}`)}</li>)}</ul>
              </div>
            ) : null}
          </Section>
          <Section title={t('quality')} description={t('qualityHint')} icon={<ScanEye />}>
            {quality.isPending ? <SkeletonRows rows={3} /> : ql ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {(['sharpness', 'exposure', 'noise'] as const).map((k) => (
                  <div key={k} className="grid gap-1">
                    <div className="flex justify-between text-xs"><span>{t(`metric.${k}`)}</span><span className="tabular">{ql[k] != null ? Math.round((ql[k] ?? 0) * 100) : '—'}</span></div>
                    <Progress value={(ql[k] ?? 0) * 100} label={t(`metric.${k}`)} tone={k === 'noise' ? ((ql[k] ?? 0) > 0.5 ? 'warning' : 'success') : (ql[k] ?? 0) < 0.4 ? 'warning' : 'success'} />
                  </div>
                ))}
                <div className="flex items-center justify-between text-xs"><span>{t('metric.ir')}</span><Badge tone={ql.ir_ok === false ? 'danger' : 'success'} size="sm">{ql.ir_ok === false ? t('irBad') : t('irOk')}</Badge></div>
              </div>
            ) : <p className="text-xs text-muted-foreground">{tc('notAvailable')}</p>}
          </Section>
        </div>
        <div className="grid content-start gap-4">
          <Section title={t('bandwidth')} description={t('bandwidthHint')} icon={<Gauge />}>
            {bw.isPending ? <SkeletonRows rows={3} /> : bw.data ? (
              <div className="grid gap-3 text-[13px]">
                <div className="grid gap-1">
                  <div className="flex justify-between text-xs"><span>{t('thisCamera')}</span><span className="tabular">{camKbps} kbps</span></div>
                  <Progress value={camKbps} max={capKbps || Math.max(camKbps, 1)} label={t('thisCamera')} />
                </div>
                <div className="grid gap-1">
                  <div className="flex justify-between text-xs"><span>{t('siteUplink')}</span><span className="tabular">{Math.round(nowKbps)} / {capKbps ? Math.round(capKbps) : '—'} kbps</span></div>
                  <Progress value={nowKbps} max={capKbps || Math.max(nowKbps, 1)} label={t('siteUplink')} tone={capKbps && nowKbps / capKbps > 0.85 ? 'danger' : capKbps && nowKbps / capKbps > 0.65 ? 'warning' : 'brand'} />
                </div>
                {capKbps && nowKbps / capKbps > 0.85 ? <p role="alert" className="text-xs text-destructive">{t('uplinkFull')}</p> : null}
                <div className="grid gap-1.5">
                  <span className="text-xs font-medium">{t('budgetMode')}</span>
                  <SegmentedControl value={bw.data.mode} onValueChange={(v) => setMode.mutate(v)} label={t('budgetMode')} size="sm" options={(['normal', 'saver', 'event_only'] as const).map((m) => ({ value: m, label: t(`modes.${m}`) }))} />
                  {!siteAccess.allowed ? <span className="text-[11px] text-muted-foreground">{t('modeNeedsAccess')}</span> : null}
                  {bw.data.last_speed_test.recommended_mode && bw.data.last_speed_test.recommended_mode !== bw.data.mode ? <span className="text-[11px] text-info">{t('recommended', { mode: t(`modes.${bw.data.last_speed_test.recommended_mode}`) })}</span> : null}
                </div>
                <LinkButton href={`/sites/${c?.site_id}/bandwidth`} variant="ghost" size="xs">{t('siteBandwidth')}</LinkButton>
              </div>
            ) : <p className="text-xs text-muted-foreground">{tc('notAvailable')}</p>}
          </Section>
          <Section title={t('stream')} icon={<Activity />}>
            <KeyValues items={[
              { label: 'FPS', value: h?.fps_in != null ? h.fps_in.toFixed(1) : '—' },
              { label: t('bitrate'), value: h?.bitrate_kbps != null ? `${h.bitrate_kbps} kbps` : '—' },
              { label: t('failures'), value: h?.consecutive_failures ?? 0 },
              { label: t('reported'), value: <Time value={h?.reported_at ?? null} mode="relative" /> },
              { label: t('codec'), value: c?.codec ?? '—' },
              { label: t('resolution'), value: c?.resolution ?? '—' },
            ]} />
            {setMode.isPending ? <p className={cn('mt-2 text-xs text-muted-foreground')}>{tc('saving')}</p> : null}
          </Section>
        </div>
      </div>
    </>
  );
}
