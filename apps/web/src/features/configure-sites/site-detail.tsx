'use client';
/**
 * Site detail (/sites/[id]) with URL tabs: overview (health, connector, maintenance, escrow + bandwidth
 * summaries, setup links), cameras, recorders (BL-02 health status), health issues, hours (week editor,
 * holidays, arming schedule) and contacts. Hours / contacts save with If-Match on config_version.
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslations, useLocale, useFormatter } from 'next-intl';
import {
  Activity, BellRing, Camera, CalendarClock, ChevronRight, CircleCheck, Clock, Gauge, HardDrive, LayoutGrid, Map as MapIcon, Pencil, Phone, Plus, Route, ScanLine, ShieldCheck, Trash2, TriangleAlert, Users, Vault, Wifi, WifiOff,
} from 'lucide-react';
import { patch } from '@/lib/api/client';
import { bodyObject, pickLocale } from '@/lib/api/json';
import { cn } from '@/lib/utils';
import { useCrumb } from '@/components/shell/shell-context';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Banner } from '@/components/ds/banner';
import { Button, IconButton } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Checkbox, RadioGroup, Radio } from '@/components/ds/controls';
import { Input, Label } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Stat } from '@/components/ds/stat';
import { EmptyState, ErrorState, SkeletonRows, useErrorMessage } from '@/components/ds/states';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ds/tabs';
import { toast } from '@/components/ds/toast';
import { formatPaise } from '@/lib/utils';
import { useBandwidth, useCameraHealth, useCameraList, useEscrow, useMaintenance, useRecorders, useSite, useSiteConnectors, useSiteHealth } from '@/features/configure-shared/queries';
import { AccessBanner, BackLink, ConflictNotice, isConflict, KeyValues, LinkButton, MaintenanceBanner, PageSkeleton, SaveBar, Section, StatusBadge, useNowMs, useUrlTab, useWriteAccess } from '@/features/configure-shared/ui';
import { SpecialDaysEditor, validateSlots, validSpecialDays, WeekEditor, WeekOverview, type DaySlot, type SpecialDay } from '@/features/configure-shared/week-editor';
import { addressLine, openNow, readContacts, readHours, writeHours, type Arming, type Contact, type Site } from './site-model';

const TABS = ['overview', 'cameras', 'recorders', 'health', 'hours', 'contacts'] as const;

export function SiteDetail({ id }: { id: string }) {
  const fmtDate = useFormatter();
  const t = useTranslations('siteSetup');
  const q = useSite(id);
  const now = useNowMs();
  const [tab, setTab] = useUrlTab(TABS, 'overview');
  const cams = useCameraList(id);
  const recs = useRecorders(id);
  const health = useSiteHealth(id);
  const isNew = useSearchParams().get('new') === '1';
  useCrumb(q.data?.name ?? null);

  if (q.isPending) return <PageSkeleton />;
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const site = q.data;
  const hours = readHours(site.business_hours);
  const isOpen = openNow(hours, site.timezone ?? 'Asia/Kolkata');

  return (
    <>
      <BackLink href="/sites" label={t('backToSites')} />
      <PageHeader
        title={site.name ?? ''}
        description={addressLine(site.address)}
        meta={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone="outline" size="sm" className="font-mono">{site.code}</Badge>
            <StatusBadge status={site.status} label={t(`statuses.${site.status ?? 'active'}`)} size="sm" />
            {health.data ? <StatusBadge status={health.data.status} label={t(`health.${health.data.status}`)} size="sm" /> : null}
            <Badge tone={isOpen ? 'success' : 'neutral'} size="sm">{isOpen ? t('openNow') : t('closedNow')}</Badge>
            {site.shadow_mode_until && Date.parse(site.shadow_mode_until) > now ? <Badge tone="info" size="sm">{t('shadowUntil', { date: fmtDate.dateTime(new Date(site.shadow_mode_until), { day: 'numeric', month: 'short', year: 'numeric' }) })}</Badge> : null}
          </div>
        }
        actions={<LinkButton href={`/sites/${id}/edit`} data-testid="edit-site"><Pencil aria-hidden />{t('editSite')}</LinkButton>}
      />
      <MaintenanceBanner siteId={id} />
      {isNew ? <Banner kind="info" className="mb-4 rounded-lg border">{t('createdNext')}</Banner> : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4" aria-label={t('tabsLabel')}>
          <TabsTrigger value="overview">{t('tabs.overview')}</TabsTrigger>
          <TabsTrigger value="cameras" count={cams.data?.length}>{t('tabs.cameras')}</TabsTrigger>
          <TabsTrigger value="recorders" count={recs.data?.length}>{t('tabs.recorders')}</TabsTrigger>
          <TabsTrigger value="health" count={health.data?.issues.length || undefined}>{t('tabs.health')}</TabsTrigger>
          <TabsTrigger value="hours">{t('tabs.hours')}</TabsTrigger>
          <TabsTrigger value="contacts">{t('tabs.contacts')}</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><Overview site={site} /></TabsContent>
        <TabsContent value="cameras"><CamerasTab siteId={id} /></TabsContent>
        <TabsContent value="recorders"><RecordersTab siteId={id} /></TabsContent>
        <TabsContent value="health"><HealthTab siteId={id} /></TabsContent>
        <TabsContent value="hours"><HoursTab key={site.config_version ?? 0} site={site} reload={() => void q.refetch()} /></TabsContent>
        <TabsContent value="contacts"><ContactsTab key={site.config_version ?? 0} site={site} reload={() => void q.refetch()} /></TabsContent>
      </Tabs>
    </>
  );
}

function Overview({ site }: { site: Site }) {
  const t = useTranslations('siteSetup');
  const locale = useLocale();
  const now = useNowMs();
  const id = site.id!;
  const health = useSiteHealth(id);
  const conns = useSiteConnectors(id, site.connection_mode === 'connector');
  const bw = useBandwidth(id);
  const escrow = useEscrow(id);
  const maint = useMaintenance(id);
  const recs = useRecorders(id);
  const conn = conns.data?.[0];
  const esc = escrow.data?.find((e) => e.site_id === id);
  const upcoming = (maint.data ?? []).filter((m) => !m.cancelled_at && Date.parse(m.ends_at ?? '') > now);

  const links: { href: string; icon: React.ReactNode; key: string }[] = [
    { href: `/sites/${id}/floor-plan`, icon: <MapIcon />, key: 'floorPlan' },
    { href: `/sites/${id}/escrow`, icon: <Vault />, key: 'escrow' },
    { href: `/sites/${id}/checklists`, icon: <CircleCheck />, key: 'checklists' },
    { href: `/sites/${id}/patrol`, icon: <Route />, key: 'patrol' },
    { href: `/sites/${id}/bandwidth`, icon: <Gauge />, key: 'bandwidth' },
    { href: `/sites/${id}/placement`, icon: <ScanLine />, key: 'placement' },
    { href: `/schedules?site=${id}`, icon: <CalendarClock />, key: 'schedules' },
    { href: `/escalation-chains`, icon: <BellRing />, key: 'escalation' },
  ];

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <div className="grid content-start gap-4 xl:col-span-2">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <Stat label={t('kpi.cameras')} value={health.data ? `${health.data.cameras_online}/${health.data.cameras_total}` : '—'} icon={<Camera />} loading={health.isPending} />
          <Stat label={t('kpi.recorders')} value={recs.data?.length ?? '—'} icon={<HardDrive />} loading={recs.isPending} />
          <Stat label={t('kpi.upload')} value={health.data?.upload_mbps ?? site.upload_mbps_tested ?? '—'} unit="Mbps" icon={<Activity />} loading={health.isPending} />
          <Stat label={t('kpi.heartbeat')} value={health.data?.last_heartbeat_at ? <Time value={health.data.last_heartbeat_at} mode="relative" /> : '—'} icon={<Clock />} loading={health.isPending} />
        </div>
        <Section title={t('issues')} icon={<TriangleAlert />} actions={<LinkButton href={`/sites/${id}?tab=health`} variant="ghost" size="xs">{t('viewAll')}<ChevronRight aria-hidden className="rtl:rotate-180" /></LinkButton>}>
          {health.isPending ? <SkeletonRows rows={2} /> : health.error ? <ErrorState error={health.error} onRetry={() => void health.refetch()} compact /> : !health.data.issues.length ? (
            <EmptyState compact icon={<ShieldCheck />} title={t('noIssues')} />
          ) : (
            <ul className="grid gap-2">
              {health.data.issues.slice(0, 4).map((i, k) => (
                <li key={k} className="flex items-start gap-2 rounded-lg border border-border p-2.5 text-[13px]">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                  <span className="min-w-0 flex-1">{pickLocale(i.message, locale)}</span>
                  <Time value={i.since} mode="relative" className="shrink-0 text-xs text-muted-foreground" />
                </li>
              ))}
            </ul>
          )}
        </Section>
        <Section title={t('setup')} description={t('setupHint')} icon={<LayoutGrid />}>
          <ul className="grid gap-2 sm:grid-cols-2">
            {links.map((l) => (
              <li key={l.key}>
                <Link href={l.href} className="group flex items-center gap-3 rounded-lg border border-border p-3 outline-none transition-colors hover:border-border-strong hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring">
                  <span className="grid size-8 place-items-center rounded-md bg-accent text-primary [&_svg]:size-4" aria-hidden>{l.icon}</span>
                  <span className="grid min-w-0 flex-1">
                    <span className="text-[13px] font-medium">{t(`links.${l.key}.title`)}</span>
                    <span className="truncate text-xs text-muted-foreground">{t(`links.${l.key}.desc`)}</span>
                  </span>
                  <ChevronRight className="size-4 text-faint transition-transform group-hover:translate-x-0.5 rtl:rotate-180" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      </div>
      <div className="grid content-start gap-4">
        <Section title={t('connection')} icon={conn?.status === 'offline' ? <WifiOff /> : <Wifi />}>
          <KeyValues
            items={[
              { label: t('cols.connection'), value: t(`modes.${site.connection_mode ?? 'connector'}.title`) },
              ...(site.connection_mode === 'connector'
                ? [
                    { label: t('connector.status'), value: conn ? <StatusBadge status={conn.status} label={t(`connector.${conn.status === 'online' ? 'online' : conn.status === 'offline' ? 'offline' : 'pending'}`)} size="sm" /> : t('connector.none') },
                    { label: t('connector.serial'), value: conn?.serial ?? '—', mono: true },
                    { label: t('connector.handshake'), value: conn?.last_handshake_at ? <Time value={conn.last_handshake_at} mode="relative" /> : '—' },
                  ]
                : []),
              ...(site.connection_mode === 'port_forward' ? [{ label: t('risk.signed'), value: site.risk_ack_signed_at ? <Time value={site.risk_ack_signed_at} mode="date" /> : <Badge tone="danger" size="sm">{t('risk.missing')}</Badge> }] : []),
              { label: t('fields.timezone'), value: site.timezone ?? 'Asia/Kolkata' },
            ]}
          />
          {conn?.status === 'offline' ? <p role="alert" className="mt-3 rounded-md bg-destructive-muted p-2 text-xs text-destructive">{t('connector.offlineHelp')}</p> : null}
        </Section>
        <Section title={t('links.escrow.title')} icon={<Vault />} actions={<LinkButton href={`/sites/${id}/escrow`} variant="ghost" size="xs">{t('manage')}</LinkButton>}>
          {escrow.isPending ? <SkeletonRows rows={2} /> : esc ? (
            <KeyValues items={[
              { label: tCommonStatus(t, esc.status), value: <StatusBadge status={esc.status} label={t(`escrowStatus.${esc.status}`)} size="sm" /> },
              { label: t('escrowCams'), value: `${esc.cameras_escrowed}/${esc.cameras_total}` },
              { label: t('escrowCost'), value: formatPaise(esc.cost_month_paise) },
            ]} />
          ) : <p className="text-xs text-muted-foreground">{t('escrowOff')}</p>}
        </Section>
        <Section title={t('links.bandwidth.title')} icon={<Gauge />} actions={<LinkButton href={`/sites/${id}/bandwidth`} variant="ghost" size="xs">{t('manage')}</LinkButton>}>
          {bw.isPending ? <SkeletonRows rows={2} /> : bw.data ? (
            <div className="grid gap-2 text-[13px]">
              <div className="flex justify-between"><span className="text-muted-foreground">{t('bwMode')}</span><Badge tone={bw.data.mode === 'normal' ? 'neutral' : 'warning'} size="sm">{t(`bwModes.${bw.data.mode}`)}</Badge></div>
              <div className="flex justify-between text-xs tabular"><span>{t('bwUsed', { used: Math.round(bw.data.month_used_gb), cap: bw.data.month_cap_gb ?? '∞' })}</span></div>
              {bw.data.month_cap_gb ? <Progress value={bw.data.month_used_gb} max={bw.data.month_cap_gb} label={t('bwUsed', { used: Math.round(bw.data.month_used_gb), cap: bw.data.month_cap_gb })} tone={bw.data.month_projected_gb > bw.data.month_cap_gb ? 'warning' : 'brand'} /> : null}
            </div>
          ) : <p className="text-xs text-muted-foreground">—</p>}
        </Section>
        {upcoming.length ? (
          <Section title={t('maintenanceTitle')} icon={<CalendarClock />}>
            <ul className="grid gap-2 text-[13px]">
              {upcoming.map((m) => (
                <li key={m.id} className="grid gap-0.5">
                  <span className="font-medium">{m.reason}</span>
                  <span className="text-xs text-muted-foreground"><Time value={m.starts_at ?? null} /> → <Time value={m.ends_at ?? null} /></span>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
      </div>
    </div>
  );
}
const tCommonStatus = (t: ReturnType<typeof useTranslations>, _s: string) => t('escrowState');

function CamerasTab({ siteId }: { siteId: string }) {
  const t = useTranslations('siteSetup');
  const tcs = useTranslations('cameraStatus');
  const cams = useCameraList(siteId);
  const health = useCameraHealth(siteId);
  if (cams.isPending) return <SkeletonRows rows={5} />;
  if (cams.error) return <ErrorState error={cams.error} onRetry={() => void cams.refetch()} />;
  if (!cams.data.length) return <Card><EmptyState icon={<Camera />} title={t('noCameras')} description={t('noCamerasHint')} action={<LinkButton href="/cameras/new" variant="primary"><Plus aria-hidden />{t('addCamera')}</LinkButton>} /></Card>;
  return (
    <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" data-testid="site-cameras">
      {cams.data.map((c) => {
        const h = health.data?.find((x) => x.camera_id === c.id);
        return (
          <li key={c.id}>
            <Link href={`/cameras/${c.id}`} className="flex items-center gap-3 rounded-xl border border-border bg-surface p-3 shadow-card outline-none hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
              <span className="grid size-9 place-items-center rounded-lg bg-surface-2 text-muted-foreground"><Camera className="size-4" aria-hidden /></span>
              <span className="grid min-w-0 flex-1">
                <span className="truncate text-[13px] font-medium">{c.name}</span>
                <span className="truncate text-xs text-muted-foreground">{t('channel', { n: c.channel ?? '—' })}{h?.fps_in ? ` · ${h.fps_in.toFixed(1)} fps` : ''}{c.analysis_enabled ? '' : ` · ${t('analysisOff')}`}</span>
              </span>
              <StatusBadge status={c.status} label={tcs.has(c.status ?? '') ? tcs(c.status ?? 'unknown') : (c.status ?? '')} size="sm" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function RecordersTab({ siteId }: { siteId: string }) {
  const t = useTranslations('siteSetup');
  const tr = useTranslations('recorders');
  const recs = useRecorders(siteId);
  if (recs.isPending) return <SkeletonRows rows={3} />;
  if (recs.error) return <ErrorState error={recs.error} onRetry={() => void recs.refetch()} />;
  if (!recs.data.length) return <Card><EmptyState icon={<HardDrive />} title={t('noRecorders')} description={t('noRecordersHint')} action={<LinkButton href={`/recorders/new?site=${siteId}`} variant="primary"><Plus aria-hidden />{t('addRecorder')}</LinkButton>} /></Card>;
  return (
    <ul className="grid gap-2">
      {recs.data.map((r) => (
        <li key={r.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-surface p-3 shadow-card">
          <HardDrive className="size-5 text-muted-foreground" aria-hidden />
          <span className="grid min-w-0 flex-1">
            <Link href={`/recorders/${r.id}`} className="truncate text-[13px] font-medium hover:underline">{r.name}</Link>
            <span className="truncate text-xs text-muted-foreground">{r.vendor} {r.model} · {r.channels} ch · <span className="font-mono">{r.host}</span></span>
          </span>
          <StatusBadge status={r.status} label={tr.has(`status.${r.status}`) ? tr(`status.${r.status}`) : (r.status ?? '')} size="sm" />
          <LinkButton href={`/recorders/${r.id}/health`} variant="ghost" size="xs">{t('recorderHealth')}</LinkButton>
        </li>
      ))}
    </ul>
  );
}

function HealthTab({ siteId }: { siteId: string }) {
  const t = useTranslations('siteSetup');
  const locale = useLocale();
  const tcs = useTranslations('cameraStatus');
  const h = useSiteHealth(siteId);
  const cams = useCameraList(siteId);
  const ch = useCameraHealth(siteId);
  if (h.isPending) return <SkeletonRows rows={4} />;
  if (h.error) return <ErrorState error={h.error} onRetry={() => void h.refetch()} />;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Section title={t('issues')} icon={<TriangleAlert />}>
        {!h.data.issues.length ? <EmptyState compact icon={<ShieldCheck />} title={t('noIssues')} /> : (
          <ul className="grid gap-2">
            {h.data.issues.map((i, k) => {
              const cam = cams.data?.find((c) => c.id === i.camera_id);
              return (
                <li key={k} className="grid gap-1 rounded-lg border border-border p-2.5 text-[13px]">
                  <span className="flex items-center gap-2"><Badge tone="warning" size="sm" className="font-mono">{i.code}</Badge>{cam ? <Link href={`/cameras/${cam.id}/diagnostics`} className="text-xs underline">{cam.name}</Link> : null}</span>
                  <span>{pickLocale(i.message, locale)}</span>
                  <span className="text-xs text-muted-foreground">{t('since')} <Time value={i.since} mode="relative" /></span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <Section title={t('cameraHealth')} icon={<Activity />}>
        {ch.isPending ? <SkeletonRows rows={4} /> : (
          <ul className="grid gap-1.5">
            {(cams.data ?? []).map((c) => {
              const x = ch.data?.find((y) => y.camera_id === c.id);
              return (
                <li key={c.id} className="flex items-center gap-2 text-[13px]">
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <span className="text-xs tabular text-muted-foreground">{x?.fps_in != null ? `${x.fps_in.toFixed(1)} fps` : '—'} · {x?.bitrate_kbps != null ? `${x.bitrate_kbps} kbps` : '—'}</span>
                  <StatusBadge status={x?.status ?? c.status} label={tcs.has(x?.status ?? c.status ?? '') ? tcs(x?.status ?? c.status ?? 'unknown') : (x?.status ?? c.status ?? '')} size="sm" />
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

function HoursTab({ site, reload }: { site: Site; reload: () => void }) {
  const t = useTranslations('siteSetup');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const initial = useMemo(() => readHours(site.business_hours), [site.business_hours]);
  const [slots, setSlots] = useState<DaySlot[]>(initial.slots);
  const [holidays, setHolidays] = useState<SpecialDay[]>(initial.holidays);
  const [arming, setArming] = useState<Arming>(initial.arming);
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify({ slots, holidays, arming }) !== JSON.stringify(initial);
  const valid = validateSlots(slots).length === 0 && validSpecialDays(holidays);
  const save = useMutation({
    mutationFn: () => patch('/sites/{id}', { params: { id: site.id! }, body: { business_hours: bodyObject(writeHours({ slots, holidays, arming }, site.business_hours)) }, headers: site.config_version ? { 'If-Match': String(site.config_version) } : {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['sites'] });
      toast.success(t('hoursSaved'));
    },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const disabled = !access.allowed;
  return (
    <div className="grid gap-4">
      <AccessBanner reason={access.reason} className="mb-0" />
      {conflict ? <ConflictNotice className="mb-0" onReload={() => { setConflict(false); reload(); }} /> : null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <Section title={t('hours')} description={t('hoursHint')}>
          <WeekEditor value={slots} onChange={setSlots} disabled={disabled} testId="site-hours" />
        </Section>
        <div className="grid content-start gap-4">
          <Section title={t('weekOverview')}><WeekOverview slots={slots} /></Section>
          <Section title={t('arming.title')} description={t('arming.desc')} icon={<ShieldCheck />}>
            <RadioGroup value={arming.mode} onValueChange={(v) => setArming({ ...arming, mode: v as Arming['mode'] })} disabled={disabled} aria-label={t('arming.title')} className="grid gap-2">
              {(['auto', 'manual'] as const).map((m) => (
                <label key={m} className="flex items-start gap-2 text-[13px]"><Radio value={m} className="mt-0.5" /><span className="grid"><span className="font-medium">{t(`arming.${m}`)}</span><span className="text-xs text-muted-foreground">{t(`arming.${m}Desc`)}</span></span></label>
              ))}
            </RadioGroup>
            {arming.mode === 'auto' ? (
              <div className="mt-3 grid grid-cols-2 gap-3">
                <div className="grid gap-1"><Label htmlFor="arm-after">{t('arming.after')}</Label><Input id="arm-after" type="number" min={0} max={240} value={arming.arm_after_min} disabled={disabled} onChange={(e) => setArming({ ...arming, arm_after_min: Math.max(0, Math.min(240, Number(e.target.value) || 0)) })} /></div>
                <div className="grid gap-1"><Label htmlFor="disarm-before">{t('arming.before')}</Label><Input id="disarm-before" type="number" min={0} max={120} value={arming.disarm_before_min} disabled={disabled} onChange={(e) => setArming({ ...arming, disarm_before_min: Math.max(0, Math.min(120, Number(e.target.value) || 0)) })} /></div>
              </div>
            ) : null}
          </Section>
        </div>
      </div>
      <Section title={t('holidays')} description={t('holidaysHint')} icon={<CalendarClock />}>
        <SpecialDaysEditor value={holidays} onChange={setHolidays} disabled={disabled} />
      </Section>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={!valid || disabled} onSave={() => save.mutate()} onReset={() => { setSlots(initial.slots); setHolidays(initial.holidays); setArming(initial.arming); }} />
    </div>
  );
}

const E164 = /^\+[1-9]\d{7,14}$/;

function ContactsTab({ site, reload }: { site: Site; reload: () => void }) {
  const t = useTranslations('siteSetup');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const access = useWriteAccess('sites:write');
  const initial = useMemo(() => readContacts(site.address), [site.address]);
  const [rows, setRows] = useState<Contact[]>(initial);
  const [conflict, setConflict] = useState(false);
  const dirty = JSON.stringify(rows) !== JSON.stringify(initial);
  const bad = (c: Contact) => ({ name: !c.name.trim(), phone: !E164.test(c.phone.replace(/\s/g, '')) });
  const valid = rows.every((c) => !bad(c).name && !bad(c).phone);
  const save = useMutation({
    mutationFn: () => patch('/sites/{id}', { params: { id: site.id! }, body: { address: bodyObject({ ...(typeof site.address === 'object' && site.address ? (site.address as object) : {}), contacts: rows.map((c) => ({ ...c, phone: c.phone.replace(/\s/g, '') })) }) }, headers: site.config_version ? { 'If-Match': String(site.config_version) } : {} }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['sites'] });
      toast.success(t('contactsSaved'));
    },
    onError: (e) => (isConflict(e) ? setConflict(true) : toast.error(errMsg(e))),
  });
  const set = (i: number, p: Partial<Contact>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...p } : r)));
  const disabled = !access.allowed;
  return (
    <div className="grid gap-4">
      <AccessBanner reason={access.reason} className="mb-0" />
      {conflict ? <ConflictNotice className="mb-0" onReload={() => { setConflict(false); reload(); }} /> : null}
      <Section title={t('contacts.title')} description={t('contacts.desc')} icon={<Users />} actions={!disabled ? <Button size="sm" variant="secondary" onClick={() => setRows([...rows, { name: '', role: '', phone: '+91', escalation: false }])}><Plus aria-hidden />{t('contacts.add')}</Button> : undefined}>
        {!rows.length ? <EmptyState compact icon={<Phone />} title={t('contacts.empty')} description={t('contacts.emptyHint')} /> : (
          <ul className="grid gap-2" data-testid="site-contacts">
            {rows.map((c, i) => {
              const b = bad(c);
              return (
                <li key={i} className="grid gap-2 rounded-lg border border-border p-2.5 md:grid-cols-[1fr_1fr_1fr_auto_auto] md:items-start">
                  <div className="grid gap-1"><Label htmlFor={`c-n-${i}`} className="text-xs">{t('contacts.name')}</Label><Input id={`c-n-${i}`} value={c.name} disabled={disabled} onChange={(e) => set(i, { name: e.target.value })} aria-invalid={b.name || undefined} />{b.name ? <span role="alert" className="text-[11px] text-destructive">{t('errors.required')}</span> : null}</div>
                  <div className="grid gap-1"><Label htmlFor={`c-r-${i}`} className="text-xs">{t('contacts.role')}</Label><Input id={`c-r-${i}`} value={c.role} disabled={disabled} placeholder={t('contacts.rolePlaceholder')} onChange={(e) => set(i, { role: e.target.value })} /></div>
                  <div className="grid gap-1"><Label htmlFor={`c-p-${i}`} className="text-xs">{t('contacts.phone')}</Label><Input id={`c-p-${i}`} value={c.phone} disabled={disabled} inputMode="tel" onChange={(e) => set(i, { phone: e.target.value })} aria-invalid={b.phone || undefined} className="font-mono" />{b.phone ? <span role="alert" className="text-[11px] text-destructive">{t('errors.phone')}</span> : null}</div>
                  <label className="flex items-center gap-2 pt-6 text-xs"><Checkbox checked={c.escalation} disabled={disabled} onCheckedChange={(v) => set(i, { escalation: v === true })} />{t('contacts.escalation')}</label>
                  {!disabled ? <IconButton size="sm" variant="ghost" className="md:mt-5" label={t('contacts.remove', { name: c.name || '—' })} onClick={() => setRows(rows.filter((_, k) => k !== i))}><Trash2 /></IconButton> : null}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <SaveBar dirty={dirty} saving={save.isPending} disabled={!valid || disabled} onSave={() => save.mutate()} onReset={() => setRows(initial)} />
      <p className={cn('text-xs text-muted-foreground')}>{t('contacts.note')}</p>
    </div>
  );
}
