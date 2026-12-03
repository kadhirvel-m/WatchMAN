'use client';
import { type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useTranslations } from 'next-intl';
import { Footprints, Gem, Truck } from 'lucide-react';
import { api } from '@/lib/api/client';
import { asNumber, asRecord } from '@/lib/api/json';
import { useMe } from '@/components/common/me-context';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent, CardHeader } from '@/components/ds/card';
import { AreaTrendChart, ChartLegend, type ChartDatum } from '@/components/ds/charts';
import { EmptyState, ErrorState, PermissionDenied, Skeleton } from '@/components/ds/states';
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from '@/components/ds/table';
import type { AlertPoint } from './alert-history';

const IST = 330 * 60_000;
const istDay = (ms: number) => Math.floor((ms + IST) / 86_400_000);
const istHour = (ms: number) => new Date(ms + IST).getUTCHours();

function Metric({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'danger' | 'warning' | undefined }) {
  return (
    <div className="min-w-0 px-4 py-3 first:ps-0 sm:first:ps-4">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className={`tabular mt-1 text-xl font-semibold leading-none tracking-tight ${tone === 'danger' ? 'text-sev-critical' : tone === 'warning' ? 'text-sev-high' : ''}`}>{value}</p>
      {sub ? <p className="mt-1 truncate text-2xs text-faint">{sub}</p> : null}
    </div>
  );
}

function MetricRow({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 divide-border-subtle border-b border-border-subtle max-sm:[&>*:nth-child(-n+2)]:border-b sm:grid-cols-4 sm:divide-x rtl:divide-x-reverse">{children}</div>;
}

/** Vertical-aware block: showroom floor for jewellery, gate & dock for logistics. */
export function VerticalPanel({ vertical, siteId, now, vehiclesOnSite, points }: { vertical: 'jewellery' | 'logistics'; siteId: string; now: number; vehiclesOnSite?: number | undefined; points: readonly AlertPoint[] }) {
  return vertical === 'logistics' ? <LogisticsPanel siteId={siteId} now={now} vehiclesOnSite={vehiclesOnSite} points={points} /> : <JewelleryPanel siteId={siteId} now={now} points={points} />;
}

function JewelleryPanel({ siteId, now, points }: { siteId: string; now: number; points: readonly AlertPoint[] }) {
  const t = useTranslations('dash.jewellery');
  const f = useFormatter();
  const { can } = useMe();
  const allowed = can('events:read');
  const q = useQuery({
    queryKey: ['events', { rule: 'footfall', site: siteId }],
    enabled: allowed,
    staleTime: 120_000,
    queryFn: () => api.events({ rule_id: 'jewellery.sales.footfall', from: new Date(Date.now() - 100 * 3_600_000).toISOString(), limit: 200, ...(siteId ? { site_id: siteId } : {}) }),
  });
  // Before opening time there is nothing to show for "today": fall back to the last trading day.
  const beforeOpen = istHour(now) < 10;
  const today = istDay(now) - (beforeOpen ? 1 : 0);
  const { data, total, yesterdaySoFar, peak } = (() => {
    const cur = new Map<number, number>();
    const prev = new Map<number, number>();
    const days = new Set<number>();
    const rows = q.data?.items ?? [];
    for (const e of rows) days.add(istDay(Date.parse(e.started_at ?? '')));
    const prevDay = [...days].filter((d) => d < today).sort((a, b) => b - a)[0];
    for (const e of rows) {
      const ms = Date.parse(e.started_at ?? '');
      const n = asNumber(asRecord(e.attributes).count_in) ?? 0;
      const m = istDay(ms) === today ? cur : istDay(ms) === prevDay ? prev : null;
      if (m) m.set(istHour(ms), (m.get(istHour(ms)) ?? 0) + n);
    }
    const nowHour = beforeOpen ? 23 : istHour(now);
    const chart: ChartDatum[] = [];
    for (let h = 10; h <= 20; h++) chart.push({ label: `${String(h).padStart(2, '0')}:00`, today: h <= nowHour ? (cur.get(h) ?? 0) : null, yesterday: prev.get(h) ?? 0 });
    const sum = [...cur.values()].reduce((s, n) => s + n, 0);
    const ySoFar = [...prev].filter(([h]) => h <= nowHour).reduce((s, [, n]) => s + n, 0);
    const best = [...cur].sort((a, b) => b[1] - a[1])[0];
    return { data: chart, total: sum, yesterdaySoFar: ySoFar, peak: best };
  })();
  const week = now - 7 * 86_400_000;
  const counter = points.filter((p) => p.at >= week && p.ruleId.startsWith('jewellery.counter.'));
  const alone = counter.filter((p) => p.ruleId === 'jewellery.counter.customer_alone_with_tray').length;
  const tray = counter.filter((p) => p.ruleId === 'jewellery.counter.tray_out_too_long').length;
  const change = yesterdaySoFar ? Math.round(((total - yesterdaySoFar) / yesterdaySoFar) * 100) : null;
  const series = [
    { key: 'today', label: beforeOpen ? t('yesterday') : t('today'), color: 'var(--chart-2)' },
    { key: 'yesterday', label: beforeOpen ? t('dayBefore') : t('yesterday'), color: 'var(--chart-axis)' },
  ];
  return (
    <Card data-testid="vertical-jewellery">
      <CardHeader
        title={t('title')}
        icon={<Gem />}
        description={t('subtitle')}
        actions={
          <Badge tone="gold" size="sm">
            {t('badge')}
          </Badge>
        }
      />
      {!allowed ? (
        <PermissionDenied compact />
      ) : (
        <>
          <MetricRow>
            <Metric label={beforeOpen ? t('footfallYesterday') : t('footfallToday')} value={q.isPending ? '—' : f.number(total)} sub={change === null ? t('noBasis') : t(beforeOpen ? 'vsDayBefore' : 'vsYesterday', { pct: `${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change)}%` })} />
            <Metric label={t('peakHour')} value={peak ? `${String(peak[0]).padStart(2, '0')}:00` : '—'} sub={peak ? t('visitors', { count: peak[1] }) : undefined} />
            <Metric label={t('counterAlerts')} value={f.number(counter.length)} sub={t('last7')} />
            <Metric label={t('trayRisk')} value={f.number(tray + alone)} sub={t('trayRiskSub', { alone })} tone={alone > 0 ? 'warning' : undefined} />
          </MetricRow>
          <CardContent>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <Footprints className="size-3.5" aria-hidden />
                {t('chartTitle')}
              </p>
              <ChartLegend series={series} />
            </div>
            {q.error && !q.data ? (
              <ErrorState error={q.error} onRetry={() => void q.refetch()} compact />
            ) : (
              <AreaTrendChart data={data} series={series} label={t('chartLabel', { count: total })} height={176} loading={q.isPending} emptyText={t('empty')} />
            )}
          </CardContent>
        </>
      )}
    </Card>
  );
}

function LogisticsPanel({ siteId, now, vehiclesOnSite, points }: { siteId: string; now: number; vehiclesOnSite?: number | undefined; points: readonly AlertPoint[] }) {
  const t = useTranslations('dash.logistics');
  const f = useFormatter();
  const { can } = useMe();
  const allowed = can('reports:read');
  const q = useQuery({ queryKey: ['vehicles', { site: siteId }], enabled: allowed, staleTime: 60_000, queryFn: () => api.vehiclesSeen({ limit: 200, ...(siteId ? { site_id: siteId } : {}) }) });
  const dayAgo = now - 86_400_000;
  const { data, entries, medianDwell, detained, unknown, onSite, recent } = (() => {
    const rows = (q.data?.items ?? []).filter((v) => v.entry_at);
    const last = rows.filter((v) => Date.parse(v.entry_at ?? '') >= dayAgo);
    const end = Math.ceil(now / 3_600_000) * 3_600_000;
    const hours: ChartDatum[] = Array.from({ length: 24 }, (_, i) => {
      const start = end - (24 - i) * 3_600_000;
      const inH = (ts?: string | null) => (ts ? Date.parse(ts) >= start && Date.parse(ts) < start + 3_600_000 : false);
      return { label: `${String(istHour(start)).padStart(2, '0')}:00`, entries: rows.filter((v) => inH(v.entry_at)).length, exits: rows.filter((v) => inH(v.exit_at)).length };
    });
    const dwell = last.map((v) => v.dwell_seconds ?? 0).filter(Boolean).sort((a, b) => a - b);
    const site = rows.filter((v) => !v.exit_at);
    return {
      data: hours,
      entries: last.length,
      medianDwell: dwell.length ? dwell[Math.floor(dwell.length / 2)]! : null,
      detained: site.filter((v) => now - Date.parse(v.entry_at ?? '') > 4 * 3_600_000).length,
      unknown: last.filter((v) => v.expected === false).length,
      onSite: site.length,
      recent: [...rows].sort((a, b) => (b.entry_at ?? '').localeCompare(a.entry_at ?? '')).slice(0, 5),
    };
  })();
  const dockIdle = points.filter((p) => p.at >= dayAgo && p.ruleId === 'logistics.dock.idle_with_truck').length;
  const series = [
    { key: 'entries', label: t('entries'), color: 'var(--chart-1)' },
    { key: 'exits', label: t('exits'), color: 'var(--chart-2)' },
  ];
  const dur = (s: number) => (s >= 3600 ? t('hm', { h: Math.floor(s / 3600), m: Math.round((s % 3600) / 60) }) : t('min', { m: Math.round(s / 60) }));
  return (
    <Card data-testid="vertical-logistics">
      <CardHeader
        title={t('title')}
        icon={<Truck />}
        description={t('subtitle')}
        actions={
          <Badge tone="brand" size="sm">
            {t('badge')}
          </Badge>
        }
      />
      {!allowed ? (
        <PermissionDenied compact />
      ) : (
        <>
          <MetricRow>
            <Metric label={t('onSite')} value={q.isPending ? '—' : f.number(siteId ? onSite : (vehiclesOnSite ?? onSite))} sub={detained ? t('detained', { count: detained }) : t('noDetained')} tone={detained ? 'warning' : undefined} />
            <Metric label={t('gateEntries')} value={q.isPending ? '—' : f.number(entries)} sub={t('last24')} />
            <Metric label={t('medianDwell')} value={medianDwell === null ? '—' : dur(medianDwell)} sub={t('limit')} />
            <Metric label={t('dockIdle')} value={f.number(dockIdle)} sub={t('unknown', { count: unknown })} />
          </MetricRow>
          <CardContent className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
            <div className="min-w-0">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-medium text-muted-foreground">{t('chartTitle')}</p>
                <ChartLegend series={series} />
              </div>
              {q.error && !q.data ? <ErrorState error={q.error} onRetry={() => void q.refetch()} compact /> : <AreaTrendChart data={data} series={series} label={t('chartLabel', { count: entries })} height={176} loading={q.isPending} emptyText={t('empty')} tickEvery={4} />}
            </div>
            <div className="min-w-0">
              <p className="mb-2 text-xs font-medium text-muted-foreground">{t('recent')}</p>
              {q.isPending ? (
                <Skeleton className="h-44" />
              ) : recent.length === 0 ? (
                <EmptyState compact icon={<Truck />} title={t('empty')} />
              ) : (
                <TableScroll className="rounded-lg border border-border">
                  <Table aria-label={t('recent')}>
                    <THead>
                      <tr>
                        <Th>{t('plate')}</Th>
                        <Th>{t('in')}</Th>
                        <Th className="text-end">{t('dwell')}</Th>
                      </tr>
                    </THead>
                    <TBody>
                      {recent.map((v) => (
                        <Tr key={v.id}>
                          <Td className="py-1.5">
                            <span className="flex items-center gap-1.5">
                              <span className="rounded border border-border-strong bg-surface-2 px-1 font-mono text-[11px] font-medium tracking-wide">{v.plate}</span>
                              {v.expected === false ? (
                                <Badge tone="warning" size="sm">
                                  {t('unknownTag')}
                                </Badge>
                              ) : null}
                            </span>
                          </Td>
                          <Td className="tabular py-1.5 text-muted-foreground">{f.dateTime(new Date(v.entry_at ?? ''), { hour: '2-digit', minute: '2-digit', hour12: false })}</Td>
                          <Td className="tabular py-1.5 text-end">
                            {v.exit_at ? (
                              dur(v.dwell_seconds ?? 0)
                            ) : (
                              <Badge tone="brand" size="sm">
                                {t('onSiteTag')}
                              </Badge>
                            )}
                          </Td>
                        </Tr>
                      ))}
                    </TBody>
                  </Table>
                </TableScroll>
              )}
            </div>
          </CardContent>
        </>
      )}
    </Card>
  );
}
