'use client';
/**
 * /patrol — BL-22 night-watchman checks: for each armed night, did the guard visit every checkpoint in every window,
 * how long the guard post sat empty, and "possibly sleeping" alerts (linked to their clips through the alert).
 */
import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { useNow, useTranslations } from 'next-intl';
import { BedDouble, Footprints, MapPin, ShieldCheck, UserX } from 'lucide-react';
import { get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames, useSites } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent } from '@/components/ds/card';
import { AreaTrendChart } from '@/components/ds/charts';
import { PageHeader } from '@/components/ds/page';
import { Progress } from '@/components/ds/progress';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { DAY, useFmt } from '@/features/monitor-shared/format';
import { ListSkeleton, MonError, Section, StatGrid } from '@/features/monitor-shared/ui';

type Round = ResponseOf<'/patrol/rounds', 'get'>['items'][number];

export const complianceTone = (pct: number | null | undefined) => (pct === null || pct === undefined ? 'neutral' : pct >= 90 ? 'success' : pct >= 70 ? 'warning' : 'danger');

export function PatrolView() {
  const t = useTranslations('ops.patrol');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const sites = useSites();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const [site, setSite] = useState('all');
  const from = new Date(now - 14 * DAY).toISOString().slice(0, 10);
  const q = useQuery({ queryKey: ['patrol', from, site], queryFn: () => get('/patrol/rounds', { query: { from: `${from}T00:00:00Z`, ...(site !== 'all' ? { site_id: site } : {}) } }) });
  const rounds = useMemo(() => [...(q.data?.items ?? [])].sort((a, b) => b.night.localeCompare(a.night)), [q.data]);
  const withPct = rounds.filter((r) => r.compliance_pct !== null && r.compliance_pct !== undefined);
  const avg = withPct.length ? withPct.reduce((s, r) => s + r.compliance_pct!, 0) / withPct.length : null;
  const trend = [...withPct].reverse().map((r) => ({ label: fmt.date(`${r.night}T12:00:00+05:30`, { day: 'numeric', month: 'short' }), pct: Math.round(r.compliance_pct!) }));
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-4 p-3">
        <div className="w-52 max-w-full">
          <Select size="sm" label={tg('site')} value={site} onValueChange={setSite} options={[{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} />
        </div>
      </Card>
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.compliance')} value={fmt.pct(avg === null ? null : avg / 100)} loading={q.isPending} icon={<ShieldCheck />} hint={t('stats.complianceHint')} />
        <Stat label={t('stats.missed')} value={rounds.reduce((s, r) => s + r.checkpoints.reduce((a, c) => a + c.missed_windows.length, 0), 0)} loading={q.isPending} icon={<MapPin />} />
        <Stat label={t('stats.empty')} value={fmt.duration(rounds.reduce((s, r) => s + r.guard_post_empty_minutes, 0) * 60)} loading={q.isPending} icon={<UserX />} />
        <Stat label={t('stats.sleeping')} value={rounds.reduce((s, r) => s + r.sleeping_alerts, 0)} loading={q.isPending} icon={<BedDouble />} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : q.isPending ? (
        <Card><ListSkeleton rows={4} /></Card>
      ) : rounds.length === 0 ? (
        <Card><EmptyState icon={<Footprints />} title={t('empty')} description={t('emptyHint')} /></Card>
      ) : (
        <>
          <Section title={t('trend')} className="mb-4">
            <AreaTrendChart data={trend} series={[{ key: 'pct', label: t('stats.compliance'), color: 'var(--chart-1)' }]} label={t('trendLabel')} height={160} format={(v) => `${v}%`} />
          </Section>
          <ul className="grid gap-3 lg:grid-cols-2">
            {rounds.map((r) => <NightCard key={r.id} r={r} site={names.site(r.site_id)} />)}
          </ul>
        </>
      )}
    </>
  );
}

function NightCard({ r, site }: { r: Round; site: string }) {
  const t = useTranslations('ops.patrol');
  const fmt = useFmt();
  return (
    <li>
      <Card className="h-full" data-testid="patrol-night">
        <CardContent className="grid gap-3 pt-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-semibold">{fmt.date(`${r.night}T12:00:00+05:30`, { weekday: 'short', day: 'numeric', month: 'short' })} · {site}</p>
              <p className="text-xs text-muted-foreground tabular-nums">{t('armed', { from: fmt.time(r.armed_from), to: r.armed_to ? fmt.time(r.armed_to) : '—' })}</p>
            </div>
            <Badge tone={complianceTone(r.compliance_pct)}>{r.compliance_pct === null || r.compliance_pct === undefined ? t('noData') : fmt.pct(r.compliance_pct / 100)}</Badge>
          </div>
          <ul className="grid gap-2">
            {r.checkpoints.map((c) => (
              <li key={c.name} className="grid gap-1">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate">{c.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t('visits', { visited: c.visited, expected: c.expected })}</span>
                </div>
                <Progress value={c.visited} max={Math.max(1, c.expected)} label={t('visitsLabel', { name: c.name, visited: c.visited, expected: c.expected })} size="sm" tone={c.visited >= c.expected ? 'success' : 'warning'} />
                {c.missed_windows.length ? (
                  <p className="text-xs text-warning">{t('missed', { windows: c.missed_windows.map((w) => `${fmt.time(w.start)}–${fmt.time(w.end)}`).join(', ') })}</p>
                ) : null}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1"><UserX className="size-3.5" aria-hidden />{t('postEmpty', { duration: fmt.duration(r.guard_post_empty_minutes * 60) })}</span>
            {r.sleeping_alerts ? <span className="inline-flex items-center gap-1 text-destructive"><BedDouble className="size-3.5" aria-hidden />{t('sleeping', { count: r.sleeping_alerts })}</span> : null}
          </div>
          {r.alert_ids.length ? (
            <div className="flex flex-wrap gap-2">
              {r.alert_ids.slice(0, 4).map((id, i) => (
                <Link key={id} href={`/alerts/${id}`} className="text-xs font-medium text-primary hover:underline">{t('openAlert', { n: i + 1 })}</Link>
              ))}
            </div>
          ) : null}
        </CardContent>
      </Card>
    </li>
  );
}
