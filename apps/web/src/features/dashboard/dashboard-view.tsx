'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Bell, Cctv, CheckCheck, Timer, ArrowRight } from 'lucide-react';
import { api } from '@/lib/api/client';
import { cameraCounts, useCameras, useNames, useSites } from '@/lib/api/hooks';
import { SEVERITIES } from '@/lib/api/types';
import { PageHeader } from '@/components/common/page-header';
import { Stat, BarSpark } from '@/components/common/stat';
import { QueryView, EmptyState } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { SeverityBadge, sevBar } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { localized, cn } from '@/lib/utils';

export function DashboardView() {
  const t = useTranslations('dashboard');
  const ts = useTranslations('severity');
  const f = useFormatter();
  const locale = useLocale();
  const names = useNames();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 30_000 });
  const week = useQuery({ queryKey: ['summary', 'week'], queryFn: () => api.dailySummary({ period: 'week' }), staleTime: 300_000 });
  const sites = useSites();
  const cams = useCameras();

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={dash} rows={6}>
        {(d) => {
          const total = d.cameras?.total ?? 0;
          const online = d.cameras?.by_status?.online ?? 0;
          const onlinePct = total ? Math.round((online / total) * 100) : 0;
          const far = week.data?.alerts?.false_alarm_rate;
          const ack = week.data?.alerts?.median_ack_seconds;
          return (
            <div className="grid gap-5">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Stat label={t('camerasOnline')} value={`${online}/${total}`} hint={t('pctOnline', { pct: onlinePct })} tone={onlinePct < 90 ? 'warn' : 'good'} icon={<Cctv />} />
                <Stat label={t('openAlerts')} value={d.alerts.open_total} tone={d.alerts.open_total > 0 ? 'bad' : 'good'} hint={t('alertsToday', { count: d.alerts.last_24h })} icon={<Bell />} />
                <Stat label={t('falseAlarmRate')} value={far === undefined ? '—' : f.number(far, { style: 'percent', maximumFractionDigits: 0 })} hint={t('last7d')} icon={<CheckCheck />} />
                <Stat label={t('medianAck')} value={ack === undefined ? '—' : t('seconds', { s: Math.round(ack) })} hint={t('last7d')} icon={<Timer />} />
              </div>
              <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Card>
                  <CardHeader>
                    <CardTitle>{t('openBySeverity')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <BarSpark label={t('openBySeverity')} data={SEVERITIES.map((s) => ({ label: ts(s), value: d.alerts.open_by_severity[s] ?? 0 }))} />
                    <div className="mt-1 flex justify-between text-xs text-muted-foreground">
                      <span>{t('events24h', { count: d.events_24h ?? 0 })}</span>
                      {d.vehicles_on_site !== undefined ? <span>{t('vehiclesOnSite', { count: d.vehicles_on_site })}</span> : null}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>{t('sites')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ul className="grid gap-2">
                      {(sites.data ?? []).map((s) => {
                        const c = cameraCounts(cams.data, s.id);
                        const tone = c.total === 0 || c.online === c.total ? 'success' : c.online === 0 ? 'danger' : 'warning';
                        return (
                          <li key={s.id}>
                            <Link href={`/sites/${s.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-surface-2">
                              <span className="min-w-0 truncate font-medium">{s.name}</span>
                              <span className="flex flex-wrap items-center gap-2">
                                <span className="tabular text-sm text-muted-foreground">
                                  {c.online}/{c.total}
                                </span>
                                <Badge tone={tone}>{t(`siteHealth.${tone}`)}</Badge>
                              </span>
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  </CardContent>
                </Card>
              </div>
            </div>
          );
        }}
      </QueryView>
      <Card className="mt-5">
        <CardHeader>
          <CardTitle>{t('needsAttention')}</CardTitle>
          <Link href="/alerts" className="inline-flex items-center gap-1 text-sm text-primary hover:underline">
            {t('allAlerts')} <ArrowRight className="size-4" aria-hidden />
          </Link>
        </CardHeader>
        <CardContent>
          <QueryView
            query={dash}
            rows={3}
            isEmpty={(d) => !d.recent_alerts.some((a) => a.status === 'open')}
            empty={<EmptyState title={t('allClear')} description={t('allClearHint')} />}
          >
            {(d) => (
              <ul className="grid gap-2">
                {d.recent_alerts.filter((a) => a.status === 'open').slice(0, 6).map((a) => (
                  <li key={a.id}>
                    <Link href={`/alerts/${a.id}`} className="flex items-stretch gap-3 rounded-md border bg-surface p-2 hover:bg-surface-2">
                      <span aria-hidden className={cn('w-1 rounded-full', sevBar(a.severity))} />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="truncate font-medium">{localized(a.title, locale)}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {names.site(a.site_id)}{a.camera_id ? ` · ${names.camera(a.camera_id)}` : ''} · <Time value={a.created_at} mode="relative" />
                        </span>
                      </span>
                      <SeverityBadge severity={a.severity} />
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </QueryView>
        </CardContent>
      </Card>
    </>
  );
}
