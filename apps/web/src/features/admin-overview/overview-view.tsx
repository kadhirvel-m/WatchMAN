'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { Activity, AlertTriangle, ArrowRight, Bell, Cctv, Cpu, Gauge, IndianRupee, Inbox, LifeBuoy, Server, ShieldAlert, Store, Timer } from 'lucide-react';
import { get, listAll } from '@/lib/api/client';
import { SEVERITIES } from '@/lib/api/types';
import { formatPaise, cn } from '@/lib/utils';
import { Badge, StatusDot } from '@/components/ds/badge';
import { buttonVariants } from '@/components/ds/button';
import { AreaTrendChart, ChartLegend, DonutChart } from '@/components/ds/charts';
import { ClientOnly } from '@/components/ds/client-only';
import { PageHeader } from '@/components/ds/page';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { SEVERITY_META, SEVERITY_ORDER } from '@/components/wm/severity';
import { Time } from '@/components/common/time';
import { useMe } from '@/components/common/me-context';
import { LiveStamp, Meter, PanelCard, TenantStatusBadge } from '@/features/admin-shared/components';
import { useAiUsage, useAllCameras, useAllTenants, useLookups } from '@/features/admin-shared/queries';
import { FALSE_ALARM_TARGET_PER_DAY, SLO_SECONDS, aiCostByDay, cameraStates, countDelivered, deliveryLatencies, falseAlarmsPerCamera, percentile } from './metrics';

const DAY = 86_400_000;
const sum = (m: Record<string, number> | undefined) => Object.values(m ?? {}).reduce((a, b) => a + b, 0);

export function OverviewView() {
  const t = useTranslations('adminOverview');
  const ts = useTranslations('severity');
  const tk = useTranslations('adminKit');
  const f = useFormatter();
  const locale = useLocale();
  const { can } = useMe();
  const now = useNow({ updateInterval: 60_000 }).getTime();

  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => get('/admin/overview'), refetchInterval: 30_000 });
  const capacity = useQuery({ queryKey: ['admin', 'capacity'], queryFn: () => get('/admin/system/capacity'), refetchInterval: 60_000, enabled: can('admin:health') });
  const alerts = useQuery({
    queryKey: ['alerts', 'platform', '7d'],
    queryFn: () => listAll((cursor) => get('/alerts', { query: { limit: 200, from: new Date(Date.now() - 7 * DAY).toISOString(), ...(cursor ? { cursor } : {}) } }), 10),
    refetchInterval: 60_000,
  });
  const deliveries = useQuery({ queryKey: ['alert-deliveries', 'platform'], queryFn: () => listAll((cursor) => get('/alert-deliveries', { query: { limit: 200, ...(cursor ? { cursor } : {}) } }), 10), refetchInterval: 60_000 });
  const usage = useAiUsage();
  const cams = useAllCameras();
  const tenants = useAllTenants();
  const fleet = useQuery({ queryKey: ['admin', 'stream-fleet'], queryFn: () => get('/admin/stream-fleet'), refetchInterval: 30_000, enabled: can('admin:health') });
  const look = useLookups();

  const o = overview.data;
  const camTotal = sum(o?.cameras);
  const camUp = (o?.cameras.online ?? 0) + (o?.cameras.degraded ?? 0);
  const onlinePct = camTotal ? camUp / camTotal : null;
  const dlq = o?.nats?.streams?.WM_DLQ?.messages ?? 0;

  const lat = deliveryLatencies(alerts.data ?? [], deliveries.data ?? []);
  const p95 = percentile(lat, 95);
  const p50 = percentile(lat, 50);
  const withinSlo = lat.length ? lat.filter((x) => x <= SLO_SECONDS).length / lat.length : null;
  const del = countDelivered(deliveries.data ?? [], now);
  const fa = falseAlarmsPerCamera(alerts.data ?? [], now, 7);
  const faOver = fa.filter((x) => x.perDay > FALSE_ALARM_TARGET_PER_DAY);
  const camName = new Map((cams.data ?? []).map((c) => [c.id ?? '', c.name ?? '']));
  const costDays = aiCostByDay(usage.data ?? [], now, 14);
  const costToday = costDays.at(-1)?.paise ?? 0;
  const costYesterday = costDays.at(-2)?.paise ?? 0;
  const cost14 = costDays.reduce((s, d) => s + d.paise, 0);
  const states = cameraStates(cams.data ?? []);
  const attention = (tenants.data ?? [])
    .filter((x) => ['grace', 'read_only', 'paused'].includes(x.status ?? '') || (x.status === 'shadow' && x.shadow_mode_until && Date.parse(x.shadow_mode_until) - now < 3 * DAY))
    .sort((a, b) => ['paused', 'read_only', 'grace', 'shadow'].indexOf(a.status ?? '') - ['paused', 'read_only', 'grace', 'shadow'].indexOf(b.status ?? ''));

  const fleetSeries = [
    { key: 'online', label: t('fleet.online'), color: 'var(--success)', value: states.online },
    { key: 'degraded', label: t('fleet.degraded'), color: 'var(--warning)', value: states.degraded },
    { key: 'tampered', label: t('fleet.tampered'), color: 'var(--chart-high)', value: states.tampered },
    { key: 'auth', label: t('fleet.authFailed'), color: 'var(--chart-4)', value: states.auth_failed },
    { key: 'offline', label: t('fleet.offline'), color: 'var(--chart-critical)', value: states.offline + states.unreachable },
  ];

  return (
    <div data-testid="admin-overview">
      <PageHeader
        title={t('title')}
        description={t('subtitle')}
        meta={<LiveStamp at={o?.at} onRefresh={() => void overview.refetch()} refreshing={overview.isFetching} />}
        actions={
          <>
            <Link href="/admin/incidents" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
              <ShieldAlert aria-hidden />
              {t('openIncidents')}
            </Link>
            <Link href="/admin/health" className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
              <Server aria-hidden />
              {t('systemHealth')}
            </Link>
          </>
        }
      />
      <ClientOnly>
        {o && (o.active_emergencies ?? 0) > 0 ? (
          <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-destructive/30 bg-destructive-muted px-4 py-2.5 text-[13px] text-destructive">
            <AlertTriangle className="size-4" aria-hidden />
            <span className="flex-1">{t('emergencyActive', { n: o.active_emergencies ?? 0 })}</span>
            <Link href="/admin/emergency" className={buttonVariants({ variant: 'destructive', size: 'xs' })}>{t('review')}</Link>
          </div>
        ) : null}

        <section aria-label={t('kpis')} className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
          <Stat label={t('kpi.customers')} icon={<Store />} loading={overview.isPending} value={f.number(sum(o?.tenants))} hint={t('kpi.customersHint', { active: o?.tenants.active ?? 0, grace: (o?.tenants.grace ?? 0) + (o?.tenants.read_only ?? 0), shadow: o?.tenants.shadow ?? 0 })} />
          <Stat
            label={t('kpi.cameras')}
            icon={<Cctv />}
            loading={overview.isPending}
            value={onlinePct === null ? '—' : f.number(onlinePct, { style: 'percent', maximumFractionDigits: 1 })}
            emphasis={onlinePct !== null && onlinePct < 0.95 ? 'warning' : 'good'}
            hint={t('kpi.camerasHint', { up: camUp, total: camTotal })}
          />
          <Stat label={t('kpi.delivered')} icon={<Bell />} loading={deliveries.isPending} value={f.number(del.delivered)} emphasis={del.failed > 0 ? 'warning' : undefined} hint={t('kpi.deliveredHint', { failed: del.failed, rate: del.rate === null ? '—' : f.number(del.rate, { style: 'percent', maximumFractionDigits: 1 }) })} />
          <Stat
            label={t('kpi.latency')}
            icon={<Timer />}
            loading={alerts.isPending || deliveries.isPending}
            value={p95 === null ? '—' : f.number(p95, { maximumFractionDigits: 0 })}
            unit={p95 === null ? undefined : t('seconds')}
            emphasis={p95 === null ? undefined : p95 > SLO_SECONDS ? 'danger' : 'good'}
            hint={t('kpi.latencyHint', { slo: SLO_SECONDS, p50: p50 === null ? '—' : Math.round(p50) })}
          />
          <Stat
            label={t('kpi.aiCost')}
            icon={<IndianRupee />}
            loading={usage.isPending}
            value={formatPaise(costToday, locale)}
            spark={costDays.map((d) => d.paise)}
            sparkTone="gold"
            delta={
              costYesterday
                ? (() => {
                    const pct = Math.round(((costToday - costYesterday) / costYesterday) * 100);
                    return { text: `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}%`, direction: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat', sentiment: pct > 15 ? 'bad' : 'neutral', basis: t('vsYesterday') } as const;
                  })()
                : undefined
            }
          />
          <Stat label={t('kpi.falseAlarms')} icon={<Gauge />} loading={alerts.isPending} value={f.number(faOver.length)} emphasis={faOver.length ? 'warning' : 'good'} hint={t('kpi.falseAlarmsHint', { target: FALSE_ALARM_TARGET_PER_DAY })} />
        </section>

        <div className="mt-4 grid gap-4 xl:grid-cols-3">
          <PanelCard
            className="xl:col-span-2"
            title={t('aiTrend.title')}
            description={t('aiTrend.subtitle', { total: formatPaise(cost14, locale) })}
            icon={<Cpu />}
            query={usage}
            actions={<Link href="/admin/ai/cost" className={buttonVariants({ variant: 'ghost', size: 'xs' })}>{t('details')}<ArrowRight aria-hidden className="rtl:rotate-180" /></Link>}
          >
            <AreaTrendChart
              label={t('aiTrend.title')}
              data={costDays.map((d) => ({ label: f.dateTime(new Date(d.day), { day: 'numeric', month: 'short' }), cost: Math.round(d.paise / 100) }))}
              series={[{ key: 'cost', label: t('aiTrend.series'), color: 'var(--chart-2)' }]}
              format={(v) => formatPaise(v * 100, locale)}
              height={210}
              tickEvery={2}
            />
          </PanelCard>

          <PanelCard title={t('fleet.title')} description={t('fleet.subtitle', { n: (cams.data ?? []).length })} icon={<Activity />} query={cams} actions={<Link href="/admin/stream-fleet" className={buttonVariants({ variant: 'ghost', size: 'xs' })}>{t('details')}<ArrowRight aria-hidden className="rtl:rotate-180" /></Link>}>
            <div className="flex flex-wrap items-center gap-5">
              <DonutChart label={t('fleet.title')} data={fleetSeries} centerValue={onlinePct === null ? '—' : f.number((states.online + states.degraded) / Math.max(1, (cams.data ?? []).length), { style: 'percent', maximumFractionDigits: 0 })} centerLabel={t('fleet.up')} size={124} />
              <ChartLegend series={fleetSeries} className="grid gap-1" />
            </div>
            {fleet.data ? (
              <ul className="mt-4 grid gap-1.5" aria-label={t('fleet.shards')}>
                {fleet.data.shards.map((s) => (
                  <li key={s.index} className="flex items-center gap-2 text-xs">
                    <StatusDot tone={s.status === 'ok' ? 'ok' : s.status === 'degraded' ? 'warning' : 'error'} />
                    <span className="font-mono">{s.instance}</span>
                    <span className="ms-auto tabular text-muted-foreground">{t('fleet.shardCams', { up: s.cameras_online, total: s.cameras })}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </PanelCard>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
          <PanelCard title={t('latency.title')} description={t('latency.subtitle', { slo: SLO_SECONDS })} icon={<Timer />} query={deliveries}>
            {lat.length === 0 ? (
              <EmptyState compact title={t('latency.empty')} />
            ) : (
              <div className="grid gap-3">
                <div className="grid grid-cols-3 gap-2 text-center">
                  {[
                    { k: 'p50', v: p50 },
                    { k: 'p95', v: p95 },
                    { k: 'max', v: percentile(lat, 100) },
                  ].map((x) => (
                    <div key={x.k} className="rounded-lg border border-border-subtle bg-surface-2 p-2">
                      <p className="text-2xs uppercase tracking-wide text-faint">{t(`latency.${x.k}`)}</p>
                      <p className={cn('tabular text-lg font-semibold', x.v !== null && x.v > SLO_SECONDS && 'text-sev-critical')}>{x.v === null ? '—' : `${Math.round(x.v)} ${t('seconds')}`}</p>
                    </div>
                  ))}
                </div>
                <Meter value={withinSlo === null ? null : withinSlo * 100} label={t('latency.within')} warnAt={101} dangerAt={101} />
                <p className="text-xs text-muted-foreground">{t('latency.withinText', { pct: withinSlo === null ? '—' : f.number(withinSlo, { style: 'percent', maximumFractionDigits: 1 }), n: lat.length })}</p>
              </div>
            )}
          </PanelCard>

          <PanelCard title={t('fa.title')} description={t('fa.subtitle', { target: FALSE_ALARM_TARGET_PER_DAY })} icon={<Gauge />} query={alerts}>
            {fa.length === 0 ? (
              <EmptyState compact title={t('fa.empty')} />
            ) : (
              <ul className="grid gap-2">
                {fa.slice(0, 6).map((x) => (
                  <li key={x.cameraId} className="grid gap-1">
                    <div className="flex items-baseline justify-between gap-2 text-xs">
                      <span className="min-w-0 truncate">
                        <span className="font-medium text-foreground">{camName.get(x.cameraId) || x.cameraId.slice(0, 8)}</span>
                        <span className="text-faint"> · {look.tenantName(x.tenantId)}</span>
                      </span>
                      <span className={cn('tabular shrink-0', x.perDay > FALSE_ALARM_TARGET_PER_DAY ? 'font-medium text-sev-high' : 'text-muted-foreground')}>{t('fa.perDay', { n: f.number(x.perDay, { maximumFractionDigits: 1 }) })}</span>
                    </div>
                    <Meter value={x.perDay} max={FALSE_ALARM_TARGET_PER_DAY * 2} label={t('fa.meter', { camera: camName.get(x.cameraId) ?? '' })} warnAt={45} dangerAt={50} hideValue />
                  </li>
                ))}
              </ul>
            )}
          </PanelCard>

          <PanelCard title={t('open.title')} description={t('open.subtitle', { n: sum(o?.open_alerts) })} icon={<Bell />} query={overview}>
            <ul className="grid gap-2">
              {[...SEVERITY_ORDER].map((s) => {
                const n = o?.open_alerts[s] ?? 0;
                const max = Math.max(1, ...SEVERITIES.map((x) => o?.open_alerts[x] ?? 0));
                return (
                  <li key={s} className="grid grid-cols-[5.5rem_1fr_2.5rem] items-center gap-2 text-xs">
                    <span className={SEVERITY_META[s].text}>{ts(s)}</span>
                    <span className="h-2 overflow-hidden rounded-full bg-surface-3">
                      <span className={cn('block h-full rounded-full', SEVERITY_META[s].solid)} style={{ width: `${(n / max) * 100}%` }} />
                    </span>
                    <span className="tabular text-end">{n}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">{t('open.footer', { alerts: o?.alerts_24h ?? 0, failed: o?.failed_deliveries_1h ?? 0 })}</p>
          </PanelCard>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
          <PanelCard title={t('attention.title')} description={t('attention.subtitle')} icon={<Store />} query={tenants} actions={<Link href="/admin/dunning" className={buttonVariants({ variant: 'ghost', size: 'xs' })}>{t('details')}<ArrowRight aria-hidden className="rtl:rotate-180" /></Link>}>
            {attention.length === 0 ? (
              <EmptyState compact title={t('attention.empty')} />
            ) : (
              <ul className="grid divide-y divide-border-subtle">
                {attention.slice(0, 6).map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
                    <Link href={`/admin/tenants/${x.id}`} className="min-w-0 flex-1 truncate text-[13px] font-medium hover:underline">{x.name}</Link>
                    <TenantStatusBadge status={x.status} />
                    <span className="w-full text-xs text-faint">
                      {x.status === 'shadow' ? t('attention.shadowEnds') : x.status === 'grace' ? t('attention.graceEnds') : t('attention.since')}{' '}
                      <Time value={x.status === 'shadow' ? x.shadow_mode_until : x.status === 'grace' ? x.grace_until : (x.paused_since ?? x.read_only_since ?? x.status_changed_at)} mode="relative" />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </PanelCard>

          <PanelCard title={t('services.title')} description={t('services.subtitle')} icon={<Server />} query={overview}>
            <ul className="grid gap-1.5">
              {Object.entries(o?.services ?? {}).map(([name, s]) => (
                <li key={name} className="flex items-center gap-2 text-xs">
                  <StatusDot tone={s.stale ? 'error' : s.status === 'ok' ? 'ok' : 'warning'} />
                  <span className="font-mono">{name}</span>
                  <span className="text-faint">{s.version}</span>
                  <Badge size="sm" className="ms-auto" tone={s.stale ? 'danger' : s.status === 'ok' ? 'success' : 'warning'}>{s.stale ? tk('stale') : tk.has(`svc.${s.status}`) ? tk(`svc.${s.status}`) : (s.status ?? '—')}</Badge>
                </li>
              ))}
              <li className="flex items-center gap-2 border-t border-border-subtle pt-2 text-xs">
                <StatusDot tone={o?.database.status === 'ok' ? 'ok' : 'error'} />
                <span>{t('services.database')}</span>
                <span className="ms-auto tabular text-muted-foreground">{o?.database.latency_ms ?? '—'} ms</span>
              </li>
              <li className="flex items-center gap-2 text-xs">
                <StatusDot tone={o?.nats?.connected ? 'ok' : 'error'} />
                <span>{t('services.nats')}</span>
                <Link href="/admin/dlq" className={cn('ms-auto inline-flex items-center gap-1 tabular hover:underline', dlq ? 'text-warning' : 'text-muted-foreground')}>
                  <Inbox className="size-3" aria-hidden />
                  {t('services.dlq', { n: dlq })}
                </Link>
              </li>
            </ul>
          </PanelCard>

          <PanelCard title={t('gpu.title')} description={t('gpu.subtitle')} icon={<Cpu />} query={capacity.fetchStatus === 'idle' && !capacity.data ? undefined : capacity}>
            {!capacity.data || capacity.data.gpus.status !== 'ok' ? (
              <EmptyState compact title={t('gpu.unavailable')} />
            ) : (
              <ul className="grid gap-2">
                {capacity.data.gpus.items.map((g) => (
                  <li key={`${g.host}-${g.gpu}`} className="grid gap-1">
                    <div className="flex justify-between text-xs">
                      <span className="font-mono">{g.host}/{g.gpu}</span>
                      <span className="text-faint">{g.model}</span>
                    </div>
                    <Meter value={g.util_percent} label={t('gpu.util', { gpu: `${g.host}/${g.gpu}` })} />
                  </li>
                ))}
              </ul>
            )}
          </PanelCard>
        </div>

        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          <PanelCard title={t('recent.title')} icon={<Store />} query={overview}>
            {o?.recent_tenants?.length ? (
              <ul className="grid divide-y divide-border-subtle">
                {o.recent_tenants.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-2 py-2 first:pt-0 last:pb-0">
                    <Link href={`/admin/tenants/${x.id}`} className="min-w-0 flex-1 truncate text-[13px] font-medium hover:underline">{x.name}</Link>
                    <Badge size="sm" tone={x.vertical === 'logistics' ? 'info' : 'gold'}>{tk.has(`vertical.${x.vertical}`) ? tk(`vertical.${x.vertical}`) : x.vertical}</Badge>
                    <TenantStatusBadge status={x.status} />
                    <Time value={x.created_at ?? null} mode="date" className="text-xs text-faint" />
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState compact title={t('recent.empty')} />
            )}
          </PanelCard>
          <PanelCard title={t('desk.title')} icon={<LifeBuoy />} query={overview}>
            <div className="grid grid-cols-2 gap-3">
              {[
                { k: 'tickets', v: o?.open_support_tickets ?? 0, href: '/admin/support' },
                { k: 'requests', v: o?.overdue_data_requests ?? 0, href: '/admin/audit' },
                { k: 'emergencies', v: o?.active_emergencies ?? 0, href: '/admin/emergency' },
                { k: 'vehicles', v: o?.vehicles_on_site ?? 0, href: '/admin/tenants' },
              ].map((x) => (
                <Link key={x.k} href={x.href} className="rounded-lg border border-border-subtle bg-surface-2 p-3 outline-none transition-colors hover:border-border-strong focus-visible:outline-2 focus-visible:outline-ring">
                  <p className="text-xs text-muted-foreground">{t(`desk.${x.k}`)}</p>
                  <p className="tabular mt-1 text-xl font-semibold">{f.number(x.v)}</p>
                </Link>
              ))}
            </div>
          </PanelCard>
        </div>
      </ClientOnly>
    </div>
  );
}
