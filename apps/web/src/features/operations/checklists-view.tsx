'use client';
/**
 * /checklists — BL-07 opening & closing checklists checked from camera keyframes: shutter down, safe locked, lights
 * off, display trays empty… Each run lists every item with its keyframe; "unknown" means no keyframe was available.
 * Days are IST days.
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useNow, useTranslations } from 'next-intl';
import { CheckCircle2, CircleHelp, DoorClosed, DoorOpen, Moon, Sun, XCircle } from 'lucide-react';
import { get } from '@/lib/api/client';
import type { ResponseOf } from '@/lib/api/types';
import { useNames, useSites } from '@/lib/api/hooks';
import { Badge } from '@/components/ds/badge';
import { Card, CardContent } from '@/components/ds/card';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { Stat } from '@/components/ds/stat';
import { EmptyState } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { DAY, istDay, useFmt } from '@/features/monitor-shared/format';
import { SignedImg } from '@/features/monitor-shared/media';
import { ListSkeleton, MonError, StatGrid } from '@/features/monitor-shared/ui';
import { cn, localized } from '@/lib/utils';

type Run = ResponseOf<'/checklist-runs', 'get'>['items'][number];
const runTone = { passed: 'success', failed: 'danger', partial: 'warning', pending: 'neutral' } as const;
const shutterTone = { closed: 'success', open: 'neutral', partly_open: 'danger', unknown: 'warning' } as const;

export function ChecklistsView() {
  const t = useTranslations('ops.checklists');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const names = useNames();
  const sites = useSites();
  const now = useNow({ updateInterval: 300_000 }).getTime();
  const [kind, setKind] = useState<'all' | 'opening' | 'closing'>('all');
  const [site, setSite] = useState('all');
  const from = new Date(now - 7 * DAY).toISOString().slice(0, 10);
  const q = useQuery({ queryKey: ['checklist-runs', from, kind, site], queryFn: () => get('/checklist-runs', { query: { from: `${from}T00:00:00Z`, ...(kind !== 'all' ? { kind } : {}), ...(site !== 'all' ? { site_id: site } : {}) } }) });
  const runs = useMemo(() => [...(q.data?.items ?? [])].sort((a, b) => b.started_at.localeCompare(a.started_at)), [q.data]);
  const byDay = useMemo(() => {
    const m = new Map<string, Run[]>();
    for (const r of runs) {
      const d = istDay(Date.parse(r.started_at));
      m.set(d, [...(m.get(d) ?? []), r]);
    }
    return [...m.entries()];
  }, [runs]);
  const failed = runs.filter((r) => r.status === 'failed' || r.status === 'partial').length;
  const partlyOpen = runs.filter((r) => r.kind === 'closing' && r.shutter_state === 'partly_open').length;
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-3">
        <SegmentedControl label={t('kind')} value={kind} onValueChange={setKind} options={(['all', 'opening', 'closing'] as const).map((k) => ({ value: k, label: t(`kinds.${k}`) }))} />
        <div className="w-52 max-w-full">
          <Select size="sm" label={tg('site')} value={site} onValueChange={setSite} options={[{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((s) => ({ value: s.id ?? '', label: s.name ?? '' }))]} />
        </div>
      </Card>
      <StatGrid label={t('summary')}>
        <Stat label={t('stats.runs')} value={runs.length} loading={q.isPending} icon={<CheckCircle2 />} hint={t('stats.runsHint')} />
        <Stat label={t('stats.passRate')} value={fmt.pct(runs.length ? runs.filter((r) => r.status === 'passed').length / runs.length : null)} loading={q.isPending} />
        <Stat label={t('stats.failed')} value={failed} loading={q.isPending} icon={<XCircle />} />
        <Stat label={t('stats.partlyOpen')} value={partlyOpen} loading={q.isPending} icon={<DoorOpen />} hint={t('stats.partlyOpenHint')} />
      </StatGrid>
      {q.error && !q.data ? (
        <Card><MonError error={q.error} onRetry={() => void q.refetch()} /></Card>
      ) : q.isPending ? (
        <Card><ListSkeleton rows={4} /></Card>
      ) : runs.length === 0 ? (
        <Card><EmptyState icon={<DoorClosed />} title={t('empty')} description={t('emptyHint')} /></Card>
      ) : (
        <div className="grid gap-5">
          {byDay.map(([day, list]) => (
            <section key={day} aria-labelledby={`cl-${day}`}>
              <h2 id={`cl-${day}`} className="mb-2 text-sm font-semibold text-muted-foreground">{fmt.date(`${day}T12:00:00+05:30`, { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
              <ul className="grid gap-3 lg:grid-cols-2">
                {list.map((r) => <RunCard key={r.id} r={r} site={names.site(r.site_id)} />)}
              </ul>
            </section>
          ))}
        </div>
      )}
    </>
  );
}

function RunCard({ r, site }: { r: Run; site: string }) {
  const t = useTranslations('ops.checklists');
  const fmt = useFmt();
  const locale = useLocale();
  const [open, setOpen] = useState(r.status !== 'passed');
  return (
    <li>
      <Card data-testid="checklist-run">
        <CardContent className="grid gap-3 pt-4">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {r.kind === 'opening' ? <Sun className="size-4 text-warning" aria-hidden /> : <Moon className="size-4 text-info" aria-hidden />}
              <div className="min-w-0">
                <p className="font-semibold">{t(`kinds.${r.kind}`)} · {site}</p>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {fmt.time(r.started_at)}
                  {r.completed_at ? `–${fmt.time(r.completed_at)}` : ''}
                  {r.by_name ? ` · ${t('by', { name: r.by_name })}` : ''}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <Badge size="sm" tone={shutterTone[r.shutter_state]}>{t(`shutter.${r.shutter_state}`)}</Badge>
              <Badge size="sm" tone={runTone[r.status]}>{t(`status.${r.status}`)}</Badge>
            </div>
          </div>
          <button type="button" className="justify-self-start text-xs font-medium text-primary hover:underline" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? t('hideItems') : t('showItems', { count: r.items.length, failed: r.items.filter((i) => i.result === 'fail').length })}
          </button>
          {open ? (
            <ul className="grid gap-2">
              {r.items.map((i) => (
                <li key={i.key} className={cn('flex items-center gap-3 rounded-md border border-border p-2', i.result === 'fail' && 'border-destructive/40 bg-destructive/5')}>
                  <SignedImg src={i.snapshot_url} alt={t('keyframe', { item: localized(i.label, locale) })} fallbackLabel={t('noKeyframe')} className="aspect-video w-24 shrink-0 rounded object-cover" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{localized(i.label, locale)}</p>
                    {i.note ? <p className="text-xs text-muted-foreground">{i.note}</p> : i.result === 'unknown' ? <p className="text-xs text-muted-foreground">{t('noKeyframe')}</p> : null}
                  </div>
                  {i.result === 'pass' ? <CheckCircle2 className="size-5 shrink-0 text-success" aria-label={t('result.pass')} /> : i.result === 'fail' ? <XCircle className="size-5 shrink-0 text-destructive" aria-label={t('result.fail')} /> : <CircleHelp className="size-5 shrink-0 text-warning" aria-label={t('result.unknown')} />}
                </li>
              ))}
            </ul>
          ) : null}
        </CardContent>
      </Card>
    </li>
  );
}
