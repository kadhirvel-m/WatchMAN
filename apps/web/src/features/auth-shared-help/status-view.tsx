'use client';
import { useFormatter, useLocale, useNow, useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { CalendarClock, CircleCheck, CircleDot, CloudOff, OctagonAlert, RefreshCw, TriangleAlert, Wrench } from 'lucide-react';
import { ApiError, get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { cn, localized } from '@/lib/utils';
import { Time } from '@/components/common/time';
import { Badge } from '@/components/ds/badge';
import { Button, IconButton } from '@/components/ds/button';
import { PageHeader } from '@/components/ds/page';
import { ErrorState, LoadingRegion, Skeleton } from '@/components/ds/states';
import { Timeline, TimelineItem } from '@/components/ds/timeline';
import { Section } from '@/features/auth-shared-kit/section';

type Status = ResponseOf<'/status', 'get'>;
type Level = Status['status'];
export const STATUS_KEY = ['status'] as const;
const STALE_MS = 5 * 60_000;

const LEVEL: Record<Level, { icon: typeof CircleCheck; cls: string; tone: 'success' | 'warning' | 'danger' | 'info' }> = {
  operational: { icon: CircleCheck, cls: 'text-success', tone: 'success' },
  degraded: { icon: TriangleAlert, cls: 'text-warning', tone: 'warning' },
  partial_outage: { icon: OctagonAlert, cls: 'text-sev-high', tone: 'warning' },
  major_outage: { icon: OctagonAlert, cls: 'text-destructive', tone: 'danger' },
  maintenance: { icon: Wrench, cls: 'text-info', tone: 'info' },
};

/** /status — overall banner, components, incidents with updates, maintenance in IST, stale marker, 501 tolerant. */
export function StatusView({ timeZone = 'Asia/Kolkata' }: { timeZone?: string }) {
  const t = useTranslations('statusPage');
  const ts = useTranslations('screens');
  const locale = useLocale();
  const f = useFormatter();
  const now = useNow({ updateInterval: 30_000 }).getTime();
  const q = useQuery({ queryKey: STATUS_KEY, queryFn: () => get('/status'), refetchInterval: 60_000, retry: 1 });
  const d = q.data;
  const stale = Boolean(d) && (q.isError || now - q.dataUpdatedAt > STALE_MS);
  const unavailable = q.error instanceof ApiError && q.error.status === 501;
  const at = (iso: string) => f.dateTime(new Date(iso), { timeZone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const tzLabel = timeZone === 'Asia/Kolkata' ? 'IST' : timeZone;

  return (
    <div className="mx-auto w-full max-w-3xl" data-testid="status">
      <PageHeader
        title={ts('statusPage')}
        description={t('description')}
        meta={
          d ? (
            <span className="inline-flex items-center gap-1.5">
              {t('checked')} <Time value={new Date(q.dataUpdatedAt).toISOString()} mode="relative" />
              <IconButton label={t('refresh')} size="sm" variant="ghost" onClick={() => void q.refetch()} disabled={q.isFetching}>
                <RefreshCw aria-hidden className={cn(q.isFetching && 'animate-spin')} />
              </IconButton>
            </span>
          ) : null
        }
      />
      {d === undefined ? (
        q.isPending ? (
          <LoadingRegion label={t('loading')} className="grid gap-4">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-48 rounded-xl" />
          </LoadingRegion>
        ) : unavailable ? (
          <div className="rounded-xl border border-border bg-surface p-6 text-center" data-testid="status-501">
            <CloudOff className="mx-auto size-8 text-faint" aria-hidden />
            <p className="mt-2 text-[13px] font-medium">{t('unavailable')}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t('unavailableHint')}</p>
            <Button variant="secondary" size="sm" className="mt-3" onClick={() => void q.refetch()}>
              <RefreshCw aria-hidden />
              {t('retry')}
            </Button>
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-surface">
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          </div>
        )
      ) : (
        <div className="grid gap-5">
          {stale ? (
            <p role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2 text-xs text-warning" data-testid="status-stale">
              <CloudOff className="size-4 shrink-0" aria-hidden />
              {t('stale', { time: at(new Date(q.dataUpdatedAt).toISOString()) })}
            </p>
          ) : null}
          <Overall level={d.status} />
          {d.maintenance.length ? (
            <Section title={t('maintenanceTitle')} description={t('maintenanceHint', { tz: tzLabel })} icon={<CalendarClock />} id="maintenance">
              <ul className="grid gap-2">
                {d.maintenance.map((m) => {
                  const live = Date.parse(m.starts_at) <= now && Date.parse(m.ends_at) > now;
                  return (
                    <li key={m.id} className="flex flex-wrap items-start gap-3 rounded-lg border border-border bg-surface-2/60 p-3" data-testid="maintenance-window">
                      <Wrench className="mt-0.5 size-4 shrink-0 text-info" aria-hidden />
                      <div className="grid min-w-0 flex-1 gap-0.5">
                        <p className="text-[13px] font-medium">{m.reason}</p>
                        <p className="tabular text-xs text-muted-foreground">
                          {at(m.starts_at)} – {at(m.ends_at)} {tzLabel}
                        </p>
                      </div>
                      <Badge tone={live ? 'info' : 'outline'} size="sm">
                        {live ? t('inProgress') : t(`scope.${m.scope}`)}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            </Section>
          ) : null}
          <Section title={t('componentsTitle')} description={t('componentsHint')} icon={<CircleDot />} id="components">
            <ul className="divide-y divide-border-subtle" data-testid="status-components">
              {d.components.map((c) => {
                const l = LEVEL[c.status];
                const Icon = l.icon;
                return (
                  <li key={c.key} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
                    <span className="text-[13px]">{localized(c.name, locale)}</span>
                    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium', l.cls)}>
                      <Icon className="size-4" aria-hidden />
                      {t(`level.${c.status}`)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </Section>
          <Section title={t('incidentsTitle')} description={t('incidentsHint')} icon={<TriangleAlert />} id="incidents">
            {d.incidents.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('noIncidents')}</p>
            ) : (
              <div className="grid gap-4">
                {d.incidents.map((i) => (
                  <article key={i.id} className="rounded-lg border border-border bg-surface-2/50 p-3" data-testid="status-incident">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[13px] font-semibold">{localized(i.title, locale)}</h3>
                      <Badge tone={i.status === 'resolved' ? 'success' : LEVEL[i.impact].tone} size="sm">
                        {t(`incident.${i.status}`)}
                      </Badge>
                    </div>
                    <p className="mt-1 text-2xs text-faint">
                      {t('started', { time: at(i.started_at) })}
                      {i.resolved_at ? ` · ${t('resolved', { time: at(i.resolved_at) })}` : ''}
                    </p>
                    {i.updates.length ? (
                      <Timeline className="mt-3" label={t('updates')}>
                        {[...i.updates].reverse().map((u, n, arr) => (
                          <TimelineItem key={u.at + n} icon={<CircleDot />} tone={n === 0 && i.status !== 'resolved' ? 'warning' : 'neutral'} title={localized(u.body, locale)} meta={`${at(u.at)} ${tzLabel}`} last={n === arr.length - 1} />
                        ))}
                      </Timeline>
                    ) : null}
                  </article>
                ))}
              </div>
            )}
          </Section>
          <p className="text-center text-2xs text-faint">{t('footer')}</p>
        </div>
      )}
    </div>
  );
}

function Overall({ level }: { level: Level }) {
  const t = useTranslations('statusPage');
  const l = LEVEL[level];
  const Icon = l.icon;
  const bad = level === 'major_outage' || level === 'partial_outage';
  return (
    <div
      role={bad ? 'alert' : 'status'}
      data-testid="status-overall"
      data-level={level}
      className={cn(
        'flex items-start gap-4 rounded-2xl border p-5',
        level === 'operational' && 'border-success/30 bg-success-bg',
        level === 'degraded' && 'border-warning/30 bg-warning-bg',
        bad && 'border-destructive/40 bg-destructive-muted',
        level === 'maintenance' && 'border-info/30 bg-info-bg',
      )}
    >
      <Icon className={cn('size-7 shrink-0', l.cls)} aria-hidden />
      <div className="grid gap-1">
        <p className="text-base font-semibold">{t(`overall.${level}`)}</p>
        <p className="text-xs text-muted-foreground">{t(`overallHint.${level}`)}</p>
      </div>
    </div>
  );
}
