'use client';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { Bell, Cctv, CheckCheck, Timer, ArrowRight } from 'lucide-react';
import { api } from '@/lib/api/client';
import { PageHeader } from '@/components/common/page-header';
import { Stat, BarSpark } from '@/components/common/stat';
import { QueryView, EmptyState } from '@/components/common/states';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { SeverityBadge, SEV_BAR } from '@/components/common/badges';
import { Time } from '@/components/common/time';
import { localized, cn } from '@/lib/utils';

export function DashboardView() {
  const t = useTranslations('dashboard');
  const f = useFormatter();
  const locale = useLocale();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 30_000 });
  const recent = useQuery({ queryKey: ['alerts', { status: 'open', limit: 6 }], queryFn: () => api.alerts({ status: 'open', limit: 6 }) });

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <QueryView query={dash} rows={6}>
        {(d) => {
          const onlinePct = d.cameras_total ? Math.round((d.cameras_online / d.cameras_total) * 100) : 0;
          return (
            <div className="grid gap-5">
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Stat label={t('camerasOnline')} value={`${d.cameras_online}/${d.cameras_total}`} hint={t('pctOnline', { pct: onlinePct })} tone={onlinePct < 90 ? 'warn' : 'good'} icon={<Cctv />} />
                <Stat label={t('openAlerts')} value={d.alerts_open} tone={d.alerts_open > 0 ? 'bad' : 'good'} hint={t('alertsToday', { count: d.alerts_today })} icon={<Bell />} />
                <Stat label={t('falseAlarmRate')} value={f.number(d.false_alarm_rate_7d, { style: 'percent', maximumFractionDigits: 0 })} hint={t('last7d')} icon={<CheckCheck />} />
                <Stat label={t('medianAck')} value={d.median_ack_s === null ? '—' : t('seconds', { s: d.median_ack_s })} hint={t('last7d')} icon={<Timer />} />
              </div>
              <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
                <Card>
                  <CardHeader>
                    <CardTitle>{t('alertsByHour')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <BarSpark label={t('alertsByHour')} data={d.alerts_by_hour.map((h) => ({ label: f.dateTime(new Date(h.hour), 'time'), value: h.count }))} />
                    <div className="mt-1 flex justify-between text-xs text-muted-foreground">
                      <span>{t('hoursAgo', { h: 24 })}</span>
                      <span>{t('now')}</span>
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>{t('sites')}</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <ul className="grid gap-2">
                      {d.sites.map((s) => (
                        <li key={s.id}>
                          <Link href={`/sites/${s.id}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-2 hover:bg-surface-2">
                            <span className="min-w-0 truncate font-medium">{s.name}</span>
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="tabular text-sm text-muted-foreground">
                                {s.cameras_online}/{s.cameras_total}
                              </span>
                              <Badge tone={s.status === 'online' ? 'success' : s.status === 'partial' ? 'warning' : 'danger'}>{t(`siteStatus.${s.status}`)}</Badge>
                            </span>
                          </Link>
                        </li>
                      ))}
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
          <QueryView query={recent} rows={3} isEmpty={(p) => p.items.length === 0} empty={<EmptyState title={t('allClear')} description={t('allClearHint')} />}>
            {(p) => (
              <ul className="grid gap-2">
                {p.items.map((a) => (
                  <li key={a.id}>
                    <Link href={`/alerts/${a.id}`} className="flex items-stretch gap-3 rounded-md border bg-surface p-2 hover:bg-surface-2">
                      <span aria-hidden className={cn('w-1 rounded-full', SEV_BAR[a.severity])} />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="truncate font-medium">{localized(a.title, locale)}</span>
                        <span className="truncate text-xs text-muted-foreground">
                          {a.site_name} · {a.camera_name} · <Time value={a.created_at} mode="relative" />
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
