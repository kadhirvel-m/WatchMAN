'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useNow, useTranslations } from 'next-intl';
import { ArrowRight, Bell, Cctv, CheckCheck, MonitorPlay, ShieldCheck, Timer, TrendingUp } from 'lucide-react';
import { api } from '@/lib/api/client';
import { siteAddress, useCameras, useNames, useSites } from '@/lib/api/hooks';
import { isMockMode } from '@/lib/env';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { buttonVariants } from '@/components/ds/button';
import { Card, CardContent, CardFooter, CardHeader } from '@/components/ds/card';
import { ClientOnly } from '@/components/ds/client-only';
import { ChartLegend, StackedBarChart } from '@/components/ds/charts';
import { PageHeader } from '@/components/ds/page';
import { EmptyState, ErrorState, LoadingRegion, PermissionDenied, Skeleton } from '@/components/ds/states';
import { Stat, type StatDelta } from '@/components/ds/stat';
import { SegmentedControl } from '@/components/ds/tabs';
import { AlertCard } from '@/components/wm/alert-card';
import { tileState } from '@/components/wm/camera-tile';
import { LiveWall } from '@/components/wm/live-wall';
import { SEVERITY_META, SEVERITY_ORDER, asSeverity } from '@/components/wm/severity';
import { SeverityHeatmap } from '@/components/wm/severity-heatmap';
import { SiteHealthList, type SiteHealth } from '@/components/wm/site-health-list';
import { useShell } from '@/components/shell/shell-context';
import type { Severity } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { useAlertAction } from '@/features/alerts/use-alert-action';
import { RANGES, bucketize, periodStats, toChartData, useAlertHistory, type RangeKey } from './alert-history';
import { ActivityFeed, FleetPanel, SeverityMix } from './dashboard-panels';
import { VerticalPanel } from './vertical-panel';

const IST = 330 * 60_000;
/** Aligns "now" up to the next bucket boundary in IST so bars sit on clock hours / days. */
const alignEnd = (now: number, bucketMs: number) => Math.ceil((now + IST) / bucketMs) * bucketMs - IST;

export function DashboardView() {
  const t = useTranslations('dashboard');
  const td = useTranslations('dash');
  const ts = useTranslations('severity');
  const f = useFormatter();
  const { can } = useMe();
  const { siteId } = useShell();
  const names = useNames();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const [range, setRange] = useState<RangeKey>('24h');

  const canAlerts = can('alerts:read');
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 30_000 });
  const history = useAlertHistory(30, canAlerts);
  const openQ = useQuery({ queryKey: ['alerts', { status: 'open', scope: 'triage' }], queryFn: () => api.alerts({ status: 'open', limit: 100 }), enabled: canAlerts, refetchInterval: 30_000 });
  const sites = useSites();
  const cams = useCameras();
  const action = useAlertAction();

  const inScope = <X extends { site_id?: string | null }>(rows: readonly X[] | undefined) => (rows ?? []).filter((r) => !siteId || r.site_id === siteId);
  const points = (history.data ?? []).filter((p) => !siteId || p.siteId === siteId);
  const cameras = inScope(cams.data);
  const camById = new Map((cams.data ?? []).map((c) => [c.id ?? '', c]));
  const openAlerts = inScope(openQ.data?.items)
        .filter((a) => a.status === 'open')
        .sort((a, b) => SEVERITY_META[asSeverity(b.severity)].rank - SEVERITY_META[asSeverity(a.severity)].rank || (b.created_at ?? '').localeCompare(a.created_at ?? ''));

  const cfg = RANGES[range];
  const end = alignEnd(now, cfg.bucketMs);
  const buckets = bucketize(points, range, end);
  const cur = periodStats(buckets);
  const prev = (range === '30d' ? null : periodStats(bucketize(points, range, end, cfg.ms)));
  const hourly = bucketize(points, '24h', alignEnd(now, 3_600_000));
  const daily = bucketize(points, '30d', alignEnd(now, 86_400_000)).slice(-14);

  const chartData = toChartData(
        buckets,
        (b) =>
          range === '24h'
            ? f.dateTime(new Date(b.start), { hour: '2-digit', minute: '2-digit', hour12: false })
            : range === '7d'
              ? f.dateTime(new Date(b.start), { weekday: 'short' })
              : f.dateTime(new Date(b.start), { day: 'numeric', month: 'short' }),
        (b) =>
          range === '30d'
            ? f.dateTime(new Date(b.start), { weekday: 'short', day: 'numeric', month: 'short' })
            : `${f.dateTime(new Date(b.start), { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })} – ${f.dateTime(new Date(b.start + cfg.bucketMs), { hour: '2-digit', minute: '2-digit', hour12: false })}`,
      );
  const series = [...SEVERITY_ORDER].reverse().map((s) => ({ key: s, label: ts(s), color: SEVERITY_META[s].chart }));

  const basis = td(`vsPrev.${range}`);
  const pctDelta = (a: number, b: number | undefined | null): StatDelta | undefined => {
    if (b === undefined || b === null || prev === null) return undefined;
    if (b === 0) return a === 0 ? { text: '0%', direction: 'flat', sentiment: 'neutral', basis } : undefined;
    const pct = Math.round(((a - b) / b) * 100);
    return { text: `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}%`, direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat', sentiment: pct > 0 ? 'bad' : pct < 0 ? 'good' : 'neutral', basis };
  };
  const diffDelta = (a: number | null, b: number | null | undefined, fmt: (n: number) => string): StatDelta | undefined => {
    if (a === null || b === null || b === undefined) return undefined;
    const d = a - b;
    const flat = Math.abs(d) < 1e-9;
    return { text: `${d > 0 ? '+' : flat ? '' : '−'}${fmt(Math.abs(d))}`, direction: flat ? 'flat' : d > 0 ? 'up' : 'down', sentiment: flat ? 'neutral' : d > 0 ? 'bad' : 'good', basis };
  };

  const openBy = openAlerts.reduce<Record<Severity, number>>((m, a) => ((m[asSeverity(a.severity)] += 1), m), { critical: 0, high: 0, medium: 0, low: 0, info: 0 });
  const camStates = cameras.reduce<Record<string, number>>((m, c) => ((m[tileState(c.status)] = (m[tileState(c.status)] ?? 0) + 1), m), {});
  const camUp = (camStates.online ?? 0) + (camStates.degraded ?? 0);
  const openHint = SEVERITY_ORDER.filter((s) => openBy[s]).slice(0, 2).map((s) => `${openBy[s]} ${ts(s).toLowerCase()}`).join(' · ');

  const siteRows: SiteHealth[] = (sites.data ?? [])
    .filter((s) => !siteId || s.id === siteId)
    .map((s) => {
      const list = (cams.data ?? []).filter((c) => c.site_id === s.id);
      const n = (st: string) => list.filter((c) => tileState(c.status) === st).length;
      return { id: s.id ?? '', name: s.name ?? '', city: siteAddress(s).city, online: n('online'), degraded: n('degraded'), offline: n('offline'), tampered: n('tampered'), openAlerts: (openQ.data?.items ?? []).filter((a) => a.site_id === s.id && a.status === 'open').length };
    });

  const wallAlerts = (() => {
    const m = new Map<string, { severity: Severity; count: number }>();
    for (const a of openAlerts) {
      if (!a.camera_id) continue;
      const sev = asSeverity(a.severity);
      const curr = m.get(a.camera_id);
      m.set(a.camera_id, { severity: curr && SEVERITY_META[curr.severity].rank >= SEVERITY_META[sev].rank ? curr.severity : sev, count: (curr?.count ?? 0) + 1 });
    }
    return m;
  })();
  // Preview: cameras that need eyes first (open alerts, then unhealthy), then the rest.
  const previewOrder = [...cameras]
        .sort((a, b) => (wallAlerts.has(b.id ?? '') ? 1 : 0) - (wallAlerts.has(a.id ?? '') ? 1 : 0) || (tileState(a.status) === 'online' ? 1 : 0) - (tileState(b.status) === 'online' ? 1 : 0))
        .map((c) => c.id ?? '');

  const vertical = dash.data?.tenant?.vertical === 'logistics' ? 'logistics' : 'jewellery';
  const loadingKpi = history.isPending && canAlerts;
  const scopeName = siteId ? names.site(siteId) : null;

  return (
    <div data-testid="dashboard">
      <PageHeader
        title={t('title')}
        description={scopeName ? td('subtitleSite', { site: scopeName }) : t('subtitle')}
        actions={
          <>
            <SegmentedControl label={td('range')} value={range} onValueChange={setRange} options={(['24h', '7d', '30d'] as const).map((r) => ({ value: r, label: td(`ranges.${r}`) }))} />
            {can('cameras:live') ? (
              <Link href="/live" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
                <MonitorPlay aria-hidden />
                {td('openWall')}
              </Link>
            ) : null}
          </>
        }
      />

      <ClientOnly fallback={<DashboardSkeleton />}>
      {dash.error && !dash.data ? (
        <Card className="mb-4">
          <ErrorState error={dash.error} onRetry={() => void dash.refetch()} compact />
        </Card>
      ) : null}

      <section aria-label={td('kpis')} className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        <Stat
          className="col-span-2 xl:col-span-1"
          label={t('openAlerts')}
          value={canAlerts ? f.number(openAlerts.length) : '—'}
          icon={<Bell />}
          loading={openQ.isPending && canAlerts}
          emphasis={openBy.critical ? 'danger' : openBy.high ? 'warning' : openAlerts.length === 0 ? 'good' : undefined}
          spark={hourly.map((b) => b.total)}
          sparkTone={openBy.critical ? 'danger' : 'warning'}
          hint={openAlerts.length ? openHint : td('nothingOpen')}
        />
        <Stat label={td('alertsIn', { range: td(`ranges.${range}`) })} value={f.number(cur.total)} icon={<TrendingUp />} loading={loadingKpi} spark={buckets.map((b) => b.total)} delta={pctDelta(cur.total, prev?.total)} hint={td(`lastRange.${range}`)} />
        <Stat
          label={t('medianAck')}
          value={cur.medianAck === null ? '—' : f.number(Math.round(cur.medianAck))}
          unit={cur.medianAck === null ? undefined : td('secondsUnit')}
          icon={<Timer />}
          loading={loadingKpi}
          spark={daily.map((b) => periodStats([b]).medianAck ?? 0)}
          sparkTone="gold"
          delta={diffDelta(cur.medianAck, prev?.medianAck, (n) => `${Math.round(n)} ${td('secondsUnit')}`)}
          hint={td(`lastRange.${range}`)}
        />
        <Stat
          label={t('falseAlarmRate')}
          value={cur.falseRate === null ? '—' : f.number(cur.falseRate, { style: 'percent', maximumFractionDigits: 0 })}
          icon={<CheckCheck />}
          loading={loadingKpi}
          spark={daily.map((b) => (b.total ? b.falseAlarms / b.total : 0))}
          sparkTone="neutral"
          delta={diffDelta(cur.falseRate === null ? null : cur.falseRate * 100, prev?.falseRate === null || prev?.falseRate === undefined ? null : prev.falseRate * 100, (n) => `${n.toFixed(1)} ${td('points')}`)}
          hint={td(`lastRange.${range}`)}
        />
        <Stat
          label={t('camerasOnline')}
          value={
            <>
              {camUp}
              <span className="text-lg font-medium text-faint">/{cameras.length}</span>
            </>
          }
          icon={<Cctv />}
          loading={cams.isPending}
          emphasis={cameras.length && camUp < cameras.length ? 'warning' : undefined}
          hint={
            cameras.length - camUp > 0
              ? [camStates.offline ? td('fleet.offline', { count: camStates.offline }) : null, camStates.tampered ? td('fleet.tampered', { count: camStates.tampered }) : null].filter(Boolean).join(' · ')
              : td('fleet.allOnline')
          }
        />
      </section>

      <div className="mt-4 grid gap-4 xl:grid-cols-12 xl:[grid-template-rows:minmax(0,1fr)_auto]">
        <Card className="flex flex-col xl:col-span-8">
          <CardHeader
            title={td('overTime')}
            description={td(`lastRange.${range}`)}
            actions={<ChartLegend series={[...series].reverse().map((s) => ({ ...s, value: f.number(cur.by[s.key as Severity]) }))} className="hidden md:flex" />}
          />
          <CardContent className="flex-1 pt-2">
            {!canAlerts ? (
              <PermissionDenied compact />
            ) : history.error && !history.data ? (
              <ErrorState error={history.error} onRetry={() => void history.refetch()} compact />
            ) : (
              <StackedBarChart
                data={chartData}
                series={series}
                titleKey="title"
                label={td('overTimeLabel', { count: cur.total, range: td(`lastRange.${range}`) })}
                height={260}
                fill
                loading={history.isPending}
                emptyText={td('noAlertsRange')}
                totalLabel={td('total')}
                tickEvery={range === '24h' ? 3 : range === '7d' ? 4 : 5}
              />
            )}
          </CardContent>
        </Card>

        <Card className="flex flex-col xl:col-span-4 xl:row-span-2">
          <CardHeader
            title={t('needsAttention')}
            icon={<ShieldCheck />}
            actions={
              openAlerts.length ? (
                <Badge tone={openBy.critical ? 'danger' : 'warning'} size="sm">
                  {td('openCount', { count: openAlerts.length })}
                </Badge>
              ) : undefined
            }
          />
          <CardContent className="flex-1 pt-2">
            {!canAlerts ? (
              <PermissionDenied compact />
            ) : openQ.isPending ? (
              <div className="grid gap-2" role="status" aria-busy="true">
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="h-[78px]" />
                ))}
              </div>
            ) : openQ.error && !openQ.data ? (
              <ErrorState error={openQ.error} onRetry={() => void openQ.refetch()} compact />
            ) : openAlerts.length === 0 ? (
              <EmptyState icon={<ShieldCheck />} title={t('allClear')} description={t('allClearHint')} />
            ) : (
              <ul className="grid grid-cols-[minmax(0,1fr)] gap-2" data-testid="triage-list">
                {openAlerts.slice(0, 5).map((a) => (
                  <li key={a.id} className="min-w-0">
                    <AlertCard
                      alert={a}
                      siteName={names.site(a.site_id)}
                      cameraName={names.camera(a.camera_id)}
                      cameraKind={camById.get(a.camera_id ?? '')?.kind}
                      onAction={can('alerts:ack') ? (act) => void action.run({ id: a.id ?? '', action: act }) : undefined}
                      pending={action.busy.has(a.id ?? '')}
                    />
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
          <CardFooter>
            <span className="min-w-0 truncate">{openAlerts.length > 5 ? td('moreOpen', { count: openAlerts.length - 5 }) : td('sortedBySeverity')}</span>
            <Link href="/alerts" className="inline-flex shrink-0 items-center gap-1 font-medium text-primary outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring">
              {t('allAlerts')} <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
            </Link>
          </CardFooter>
        </Card>

        <Card className="xl:col-span-5">
          <CardHeader title={td('heatmap')} description={td('heatmapHint')} />
          <CardContent className="pt-2">
            {canAlerts ? <SeverityHeatmap points={points.map((p) => ({ at: new Date(p.at).toISOString(), severity: p.severity }))} now={now} loading={history.isPending} label={td('heatmapLabel')} /> : <PermissionDenied compact />}
          </CardContent>
        </Card>
        <Card className="xl:col-span-3">
          <CardHeader title={td('mix')} description={td(`lastRange.${range}`)} />
          <CardContent className="pt-2">{canAlerts ? <SeverityMix stats={cur} loading={history.isPending} points={points} from={end - cfg.ms} /> : <PermissionDenied compact />}</CardContent>
        </Card>

        <Card className="xl:col-span-6">
          <CardHeader
            title={td('wallPreview')}
            icon={<MonitorPlay />}
            actions={
              <>
                <Badge tone="outline" size="sm">
                  {td('snapshotMode')}
                </Badge>
                {can('cameras:live') ? (
                  <Link href="/live" className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
                    {td('openWall')} <ArrowRight className="rtl:rotate-180" aria-hidden />
                  </Link>
                ) : null}
              </>
            }
          />
          <CardContent className="pt-2">
            {!can('cameras:live') ? (
              <PermissionDenied compact />
            ) : cams.isPending ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {Array.from({ length: 4 }, (_, i) => (
                  <Skeleton key={i} className="aspect-video h-auto" />
                ))}
              </div>
            ) : cams.error && !cams.data ? (
              <ErrorState error={cams.error} onRetry={() => void cams.refetch()} compact />
            ) : cameras.length === 0 ? (
              <EmptyState compact icon={<Cctv />} title={td('noCameras')} description={td('noCamerasHint')} />
            ) : (
              <LiveWall cameras={cameras} layout={4} order={previewOrder} siteName={names.site} alerts={wallAlerts} simulate={isMockMode} preview />
            )}
          </CardContent>
        </Card>
        <Card className="xl:col-span-3">
          <CardHeader title={td('siteHealth')} description={td('sitesCount', { count: siteRows.length })} />
          {sites.isPending ? (
            <CardContent className="grid gap-2 pt-2">
              <Skeleton className="h-16" />
              <Skeleton className="h-16" />
            </CardContent>
          ) : sites.error && !sites.data ? (
            <ErrorState error={sites.error} onRetry={() => void sites.refetch()} compact />
          ) : siteRows.length === 0 ? (
            <EmptyState compact title={td('noSites')} />
          ) : (
            <SiteHealthList sites={siteRows} hrefFor={can('sites:read') ? (id) => `/sites/${id}` : undefined} className="pt-1" />
          )}
        </Card>
        <Card className="xl:col-span-3">
          <CardHeader title={td('fleet.title')} description={td('fleet.count', { count: cameras.length })} />
          <CardContent className="pt-2">
            <FleetPanel cameras={cameras} loading={cams.isPending} error={cams.error && !cams.data ? cams.error : null} onRetry={() => void cams.refetch()} siteName={names.site} />
          </CardContent>
        </Card>

        <div className="xl:col-span-8">
          <VerticalPanel vertical={vertical} siteId={siteId} now={now} vehiclesOnSite={dash.data?.vehicles_on_site} points={points} />
        </div>
        <Card className="xl:col-span-4">
          <CardHeader title={td('activity.title')} />
          <CardContent className="pt-2">
            <ActivityFeed recent={dash.data?.recent_alerts ?? []} loading={dash.isPending} />
          </CardContent>
        </Card>
      </div>
      </ClientOnly>
    </div>
  );
}

function DashboardSkeleton() {
  return (
    <LoadingRegion>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-[124px] rounded-xl" />
        ))}
      </div>
      <div className="mt-4 grid gap-4 xl:grid-cols-12">
        <Skeleton className="h-[380px] rounded-xl xl:col-span-8" />
        <Skeleton className="h-[380px] rounded-xl xl:col-span-4" />
        <Skeleton className="h-64 rounded-xl xl:col-span-6" />
        <Skeleton className="h-64 rounded-xl xl:col-span-6" />
      </div>
    </LoadingRegion>
  );
}
