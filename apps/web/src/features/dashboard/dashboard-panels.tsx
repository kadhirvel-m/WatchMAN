'use client';
import { useMemo } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useTranslations } from 'next-intl';
import { Bell, Check, EyeOff, FileLock2, History, MonitorPlay, Pencil, Siren, SlidersHorizontal, ThumbsDown, UserCog, VideoOff, type LucideIcon } from 'lucide-react';
import { api } from '@/lib/api/client';
import { useNames } from '@/lib/api/hooks';
import type { Camera, TenantDashboard } from '@/lib/api/types';
import { localized } from '@/lib/utils';
import { useMe } from '@/components/common/me-context';
import { Time } from '@/components/common/time';
import { StatusDot } from '@/components/ds/badge';
import { ChartLegend, DonutChart } from '@/components/ds/charts';
import { EmptyState, ErrorState, Skeleton } from '@/components/ds/states';
import { Timeline, TimelineItem, type TimelineTone } from '@/components/ds/timeline';
import { tileState } from '@/components/wm/camera-tile';
import { SEVERITY_META, SEVERITY_ORDER } from '@/components/wm/severity';
import type { AlertPoint, PeriodStats } from './alert-history';

/** Severity donut + the rules that fired most in the period. */
export function SeverityMix({ stats, loading, points, from }: { stats: PeriodStats; loading: boolean; points: readonly AlertPoint[]; from: number }) {
  const ts = useTranslations('severity');
  const td = useTranslations('dash');
  const locale = useLocale();
  const defs = useQuery({ queryKey: ['rule-definitions'], queryFn: () => api.ruleDefinitions(), staleTime: 600_000, select: (p) => new Map(p.items.map((r) => [r.id ?? '', r.name])) });
  const top = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of points) if (p.at >= from) m.set(p.ruleId, (m.get(p.ruleId) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]).slice(0, 4);
  }, [points, from]);
  if (loading) return <Skeleton className="h-[184px] w-full" />;
  const data = SEVERITY_ORDER.map((s) => ({ key: s, label: ts(s), value: stats.by[s], color: SEVERITY_META[s].chart }));
  const max = top[0]?.[1] ?? 1;
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
      <div className="flex items-center gap-4">
        <DonutChart data={data} label={td('mixLabel', { count: stats.total })} centerValue={stats.total} centerLabel={td('alertsWord')} size={104} emptyText={td('noAlertsRange')} />
        <ChartLegend className="flex-col items-start gap-y-1.5" series={data.filter((d) => d.value > 0).map((d) => ({ key: d.key, label: d.label, color: d.color, value: d.value }))} />
      </div>
      {top.length ? (
        <div>
          <p className="eyebrow mb-1.5">{td('topRules')}</p>
          <ul className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
            {top.map(([rule, n]) => (
              <li key={rule} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
                <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate text-muted-foreground">{localized(defs.data?.get(rule), locale) || rule.split('.').pop()?.replace(/_/g, ' ')}</span>
                  <span className="tabular shrink-0 font-medium">{n}</span>
                </div>
                <div aria-hidden className="h-1 overflow-hidden rounded-full bg-surface-3">
                  <div className="h-full rounded-full bg-primary/70" style={{ width: `${(n / max) * 100}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** Camera fleet by state + the cameras that need a visit, worst first. */
export function FleetPanel({ cameras, loading, error, onRetry, siteName }: { cameras: readonly Camera[]; loading: boolean; error: unknown; onRetry: () => void; siteName: (id: string | null | undefined) => string }) {
  const td = useTranslations('dash.fleet');
  const tcs = useTranslations('cameraStatus');
  const { can } = useMe();
  if (loading) return <Skeleton className="h-[184px] w-full" />;
  if (error) return <ErrorState error={error} onRetry={onRetry} compact />;
  if (!cameras.length) return <EmptyState compact title={td('none')} />;
  const count = (s: string) => cameras.filter((c) => tileState(c.status) === s).length;
  const data = [
    { key: 'online', label: tcs('online'), value: count('online'), color: 'var(--success)' },
    { key: 'degraded', label: tcs('degraded'), value: count('degraded'), color: 'var(--warning)' },
    { key: 'tampered', label: tcs('tampered'), value: count('tampered'), color: 'var(--sev-high)' },
    { key: 'offline', label: tcs('offline'), value: count('offline'), color: 'var(--destructive)' },
  ];
  const up = data[0]!.value + data[1]!.value;
  const problems = cameras.filter((c) => tileState(c.status) !== 'online').sort((a, b) => (tileState(a.status) === 'degraded' ? 1 : 0) - (tileState(b.status) === 'degraded' ? 1 : 0));
  return (
    <div className="grid gap-4">
      <div className="flex items-center gap-4">
        <DonutChart data={data} label={td('donutLabel', { up, total: cameras.length })} centerValue={`${Math.round((up / cameras.length) * 100)}%`} centerLabel={td('available')} size={104} />
        <ChartLegend className="flex-col items-start gap-y-1.5" series={data.filter((d) => d.value > 0)} />
      </div>
      <div>
        <p className="eyebrow mb-1.5">{td('attention')}</p>
        {problems.length === 0 ? (
          <p className="text-xs text-muted-foreground">{td('allOnline')}</p>
        ) : (
          <ul className="grid gap-px">
            {problems.slice(0, 4).map((c) => {
              const st = tileState(c.status);
              const Icon = st === 'tampered' ? EyeOff : VideoOff;
              const row = (
                <>
                  <span aria-hidden className={st === 'degraded' ? 'text-warning' : st === 'tampered' ? 'text-sev-high' : 'text-destructive'}>
                    {st === 'degraded' ? <StatusDot tone="degraded" className="mx-1" /> : <Icon className="size-3.5" />}
                  </span>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-xs font-medium">
                      {c.name} <span className="font-normal text-faint">· {siteName(c.site_id)}</span>
                    </span>
                    <span className="truncate text-2xs text-faint">{c.status_reason ?? tcs(st)}</span>
                  </span>
                </>
              );
              return (
                <li key={c.id}>
                  {can('cameras:read') ? (
                    <Link href={`/cameras/${c.id}`} className="-mx-1.5 flex items-center gap-2 rounded-md px-1.5 py-1.5 outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring">
                      {row}
                    </Link>
                  ) : (
                    <div className="flex items-center gap-2 py-1.5">{row}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

const ACTIONS: Record<string, { key: string; icon: LucideIcon; tone: TimelineTone }> = {
  'alert.ack': { key: 'ack', icon: Check, tone: 'success' },
  'alert.false_alarm': { key: 'falseAlarm', icon: ThumbsDown, tone: 'neutral' },
  'alert.real_incident': { key: 'realIncident', icon: Siren, tone: 'warning' },
  'alert.escalate': { key: 'escalate', icon: Siren, tone: 'danger' },
  'alert.resolve': { key: 'resolve', icon: Check, tone: 'success' },
  'camera.live_view': { key: 'liveView', icon: MonitorPlay, tone: 'info' },
  'camera.update': { key: 'cameraUpdate', icon: Pencil, tone: 'neutral' },
  'camera.reconnect': { key: 'reconnect', icon: History, tone: 'neutral' },
  'evidence_pack.create': { key: 'evidence', icon: FileLock2, tone: 'gold' },
  'rule_config.update': { key: 'ruleUpdate', icon: SlidersHorizontal, tone: 'brand' },
  'zones.update': { key: 'zoneUpdate', icon: Pencil, tone: 'brand' },
  'clip.url': { key: 'clipView', icon: MonitorPlay, tone: 'info' },
  'alert.snapshot_viewed': { key: 'snapshotView', icon: MonitorPlay, tone: 'info' },
  'support.impersonation.start': { key: 'viewAs', icon: UserCog, tone: 'gold' },
};

interface FeedItem {
  id: string;
  at: string;
  node: React.ReactNode;
  icon: LucideIcon;
  tone: TimelineTone;
}

/** What people and the system did recently: audit entries (when permitted) merged with newly raised alerts. */
export function ActivityFeed({ recent, loading }: { recent: TenantDashboard['recent_alerts']; loading: boolean }) {
  const t = useTranslations('dash.activity');
  const locale = useLocale();
  const { can } = useMe();
  const names = useNames();
  const canAudit = can('audit:read');
  const audit = useQuery({ queryKey: ['audit', 'feed'], queryFn: () => api.audit({ limit: 20 }), enabled: canAudit, refetchInterval: 60_000 });
  const members = useQuery({ queryKey: ['members'], queryFn: api.members, enabled: can('users:read'), staleTime: 300_000, select: (p) => new Map(p.items.map((m) => [m.user_id, m.full_name ?? ''])) });

  if (loading || (canAudit && audit.isPending)) {
    return (
      <div className="grid gap-3" role="status" aria-busy="true">
        {Array.from({ length: 5 }, (_, i) => (
          <Skeleton key={i} className="h-9" />
        ))}
      </div>
    );
  }
  const items: FeedItem[] = [];
  for (const a of audit.data?.items ?? []) {
    const def = ACTIONS[a.action ?? ''];
    if (!def) continue;
    const who = members.data?.get(a.actor_id ?? '') || t('someone');
    const target = a.resource_type === 'cameras' ? names.camera(a.resource_id) : '';
    items.push({
      id: `audit${a.id}`,
      at: a.occurred_at ?? '',
      icon: def.icon,
      tone: def.tone,
      node: (
        <>
          <span className="font-medium">{who}</span> <span className="text-muted-foreground">{t(`actions.${def.key}`)}</span>
          {target ? <span className="text-muted-foreground"> · {target}</span> : null}
        </>
      ),
    });
  }
  for (const a of recent.slice(0, 6)) {
    items.push({
      id: `alert${a.id}`,
      at: a.created_at,
      icon: Bell,
      tone: a.severity === 'critical' ? 'danger' : a.severity === 'high' ? 'warning' : 'neutral',
      node: (
        <>
          <span className="text-muted-foreground">{t('raised')}</span>{' '}
          <Link href={`/alerts/${a.id}`} className="font-medium outline-none hover:underline focus-visible:outline-2 focus-visible:outline-ring">
            {localized(a.title, locale)}
          </Link>
        </>
      ),
    });
  }
  items.sort((a, b) => b.at.localeCompare(a.at));
  if (!items.length) return <EmptyState compact icon={<History />} title={t('empty')} description={t('emptyHint')} />;
  const shown = items.slice(0, 8);
  return (
    <Timeline label={t('title')}>
      {shown.map((it, i) => {
        const Icon = it.icon;
        return <TimelineItem key={it.id} icon={<Icon />} tone={it.tone} title={<span className="line-clamp-2">{it.node}</span>} meta={<Time value={it.at} mode="relative" />} last={i === shown.length - 1} />;
      })}
    </Timeline>
  );
}
