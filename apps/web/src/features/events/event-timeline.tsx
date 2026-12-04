'use client';
/**
 * /timeline — one IST day, one lane per camera: every detection (dot, coloured by severity) and every alert (ring)
 * at its exact time. Zoom from the whole day down to an hour, jump to a time, and click any mark to open it.
 * Dense periods are bucketed per pixel column so thousands of events stay cheap to draw.
 */
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';
import { useNow, useTranslations } from 'next-intl';
import { ChevronLeft, ChevronRight, Clock, ZoomIn } from 'lucide-react';
import { useCameras, useSites } from '@/lib/api/hooks';
import { Button, IconButton } from '@/components/ds/button';
import { Card } from '@/components/ds/card';
import { Input } from '@/components/ds/input';
import { PageHeader } from '@/components/ds/page';
import { Select } from '@/components/ds/select';
import { EmptyState, SkeletonRows } from '@/components/ds/states';
import { SegmentedControl } from '@/components/ds/tabs';
import { useAlertList, useEventList, type AlertRow, type EventRow } from '@/features/monitor-shared/api';
import { DAY, HOUR, istDay, useFmt } from '@/features/monitor-shared/format';
import { MonError, useRuleNames } from '@/features/monitor-shared/ui';
import { cn } from '@/lib/utils';

const ZOOMS = ['24', '6', '1'] as const;
const sevColor: Record<string, string> = { critical: 'var(--chart-critical)', high: 'var(--chart-high)', medium: 'var(--warning)', low: 'var(--chart-1)', info: 'var(--chart-info)' };
const BUCKETS = 240;
/** Mark columns are at least this far apart so every mark keeps a 24px target (WCAG 2.5.8). */
const MARK_PITCH = 26;

/** Width of the lane area, tracked so mark columns never crowd below MARK_PITCH. */
function useLaneColumns() {
  const [cols, setCols] = useState(24);
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = () => setCols(Math.max(12, Math.floor(el.clientWidth / MARK_PITCH)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [cols, ref] as const;
}

export interface Mark { id: string; at: number; kind: 'event' | 'alert'; severity: string; label: string; href: string }

/** Group marks into at most BUCKETS columns across [start, end); keeps the worst severity per column. */
export function bucketMarks(marks: readonly Mark[], start: number, end: number, n = BUCKETS) {
  const order = ['info', 'low', 'medium', 'high', 'critical'];
  const cols = new Map<number, Mark[]>();
  for (const m of marks) {
    if (m.at < start || m.at >= end) continue;
    const i = Math.floor(((m.at - start) / (end - start)) * n);
    cols.set(i, [...(cols.get(i) ?? []), m]);
  }
  return [...cols.entries()].map(([i, ms]) => ({ i, pct: ((i + 0.5) / n) * 100, marks: ms, worst: ms.reduce((w, m) => (order.indexOf(m.severity) > order.indexOf(w.severity) ? m : w), ms[0]!) }));
}

export function EventTimeline() {
  const t = useTranslations('timeline');
  const tg = useTranslations('monShared');
  const fmt = useFmt();
  const rule = useRuleNames();
  const [laneCols, measureLane] = useLaneColumns();
  const now = useNow({ updateInterval: 60_000 }).getTime();
  const today = istDay(now);
  const [s, setS] = useQueryStates(
    { day: parseAsString.withDefault(today), site: parseAsString.withDefault(''), zoom: parseAsStringLiteral(ZOOMS).withDefault('24'), at: parseAsString.withDefault('') },
    { history: 'replace', clearOnDefault: true },
  );
  const sites = useSites();
  const cams = useCameras(s.site || undefined);
  const dayStart = Date.parse(`${s.day}T00:00:00+05:30`);
  const span = Number(s.zoom) * HOUR;
  const focus = s.at ? Date.parse(`${s.day}T${s.at}:00+05:30`) : dayStart + 12 * HOUR;
  const start = s.zoom === '24' ? dayStart : Math.max(dayStart, Math.min(dayStart + DAY - span, focus - span / 2));
  const end = start + span;
  const q = { from: new Date(dayStart).toISOString(), to: new Date(dayStart + DAY).toISOString(), ...(s.site ? { site_id: s.site } : {}) };
  const events = useEventList(q);
  const alerts = useAlertList(q);
  const marks = useMemo(() => {
    const m = new Map<string, Mark[]>();
    const add = (cam: string | null | undefined, mark: Mark) => m.set(cam ?? '', [...(m.get(cam ?? '') ?? []), mark]);
    for (const e of (events.data ?? []) as EventRow[]) add(e.camera_id, { id: e.id ?? '', at: Date.parse(e.started_at ?? ''), kind: 'event', severity: e.severity ?? 'info', label: rule(e.rule_id), href: `/events/${e.id}` });
    for (const a of (alerts.data ?? []) as AlertRow[]) add(a.camera_id, { id: a.id ?? '', at: Date.parse(a.created_at ?? ''), kind: 'alert', severity: a.severity ?? 'high', label: rule(a.rule_id), href: `/alerts/${a.id}` });
    return m;
  }, [events.data, alerts.data, rule]);
  const lanes = (cams.data ?? []).filter((c) => marks.has(c.id ?? '') || !s.site || c.site_id === s.site);
  const nTicks = s.zoom === '24' ? 9 : s.zoom === '6' ? 7 : 5;
  const ticks = Array.from({ length: nTicks }, (_, i) => start + (span / (nTicks - 1)) * i);
  const total = (events.data?.length ?? 0) + (alerts.data?.length ?? 0);
  const nowPct = now >= start && now < end ? ((now - start) / span) * 100 : null;
  const shiftDay = (d: number) => void setS({ day: istDay(dayStart + d * DAY + HOUR), at: '' });
  const pending = events.isPending || alerts.isPending || cams.isPending;
  return (
    <>
      <PageHeader title={t('title')} description={t('description')} />
      <Card className="mb-4 flex flex-wrap items-end gap-3 p-3">
        <div className="flex items-end gap-1">
          <IconButton label={t('prevDay')} variant="outline" size="sm" onClick={() => shiftDay(-1)}><ChevronLeft /></IconButton>
          <label className="grid gap-1 text-xs font-medium">
            {t('day')}
            <Input type="date" value={s.day} max={today} onChange={(e) => e.target.value && void setS({ day: e.target.value, at: '' })} className="h-8 w-40" />
          </label>
          <IconButton label={t('nextDay')} variant="outline" size="sm" disabled={s.day >= today} onClick={() => shiftDay(1)}><ChevronRight /></IconButton>
        </div>
        <div className="w-48 max-w-full">
          <Select size="sm" label={tg('site')} value={s.site || 'all'} onValueChange={(v) => void setS({ site: v === 'all' ? '' : v })} options={[{ value: 'all', label: tg('allSites') }, ...(sites.data ?? []).map((x) => ({ value: x.id ?? '', label: x.name ?? '' }))]} />
        </div>
        <SegmentedControl label={t('zoom')} value={s.zoom} onValueChange={(z) => void setS({ zoom: z })} options={ZOOMS.map((z) => ({ value: z, label: t(`zooms.${z}`) }))} />
        <form
          className="flex items-end gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            const v = String(new FormData(e.currentTarget).get('jump') ?? '');
            if (/^\d{2}:\d{2}$/.test(v)) void setS({ at: v, zoom: s.zoom === '24' ? '1' : s.zoom });
          }}
        >
          <label className="grid gap-1 text-xs font-medium">
            {t('jump')}
            <Input name="jump" type="time" defaultValue={s.at} className="h-8 w-28" />
          </label>
          <Button type="submit" size="sm" variant="outline"><Clock aria-hidden />{t('go')}</Button>
        </form>
        <p className="ms-auto text-xs text-muted-foreground" aria-live="polite">{t('count', { count: total })}</p>
      </Card>
      {events.error && !events.data ? (
        <Card><MonError error={events.error} onRetry={() => void events.refetch()} /></Card>
      ) : pending ? (
        <Card className="p-4"><SkeletonRows rows={6} /></Card>
      ) : lanes.length === 0 ? (
        <Card><EmptyState title={t('noCameras')} /></Card>
      ) : (
        <Card className="overflow-hidden" data-testid="timeline-lanes">
          <div className="scrollbar-thin overflow-x-auto">
            <div className="min-w-[44rem]">
              <div className="grid grid-cols-[11rem_1fr] border-b border-border text-2xs text-faint">
                <span className="px-3 py-2">{tg('camera')}</span>
                <div ref={measureLane} className="relative h-8">
                  {ticks.map((tk, i) => (
                    <span key={tk} className={cn('absolute top-2 -translate-x-1/2 tabular-nums', i === 0 && 'translate-x-0', i === ticks.length - 1 && '-translate-x-full')} style={{ insetInlineStart: `${((tk - start) / span) * 100}%` }}>
                      {fmt.time(new Date(tk).toISOString())}
                    </span>
                  ))}
                </div>
              </div>
              <ul aria-label={t('lanes')}>
                {lanes.map((c) => {
                  const cols = bucketMarks(marks.get(c.id ?? '') ?? [], start, end, Math.min(BUCKETS, laneCols));
                  return (
                    <li key={c.id} className="grid grid-cols-[11rem_1fr] border-b border-border last:border-b-0">
                      <span className="truncate px-3 py-2.5 text-sm">{c.name}</span>
                      <div className="relative h-10">
                        {ticks.map((tk) => <span key={tk} aria-hidden className="absolute inset-y-0 w-px bg-border/60" style={{ insetInlineStart: `${((tk - start) / span) * 100}%` }} />)}
                        {nowPct !== null ? <span aria-hidden className="absolute inset-y-0 w-0.5 bg-primary" style={{ insetInlineStart: `${nowPct}%` }} /> : null}
                        {cols.map((col) => {
                          const m = col.worst;
                          const label = col.marks.length > 1 ? t('many', { count: col.marks.length, time: fmt.time(new Date(m.at).toISOString()), what: m.label }) : t('one', { time: fmt.time(new Date(m.at).toISOString()), what: m.label, kind: m.kind });
                          return (
                            <Link
                              key={col.i}
                              href={col.marks.length > 1 && s.zoom !== '1' ? `?day=${s.day}${s.site ? `&site=${s.site}` : ''}&zoom=1&at=${fmt.time(new Date(m.at).toISOString())}` : m.href}
                              aria-label={label}
                              title={label}
                              className="absolute top-1/2 grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              style={{ insetInlineStart: `${col.pct}%` }}
                            >
                              <span aria-hidden className={cn('rounded-full', m.kind === 'alert' ? 'size-4 border-2 bg-surface' : 'size-3', col.marks.length > 1 && 'ring-2 ring-current/30')} style={m.kind === 'alert' ? { borderColor: sevColor[m.severity] } : { background: sevColor[m.severity] }} />
                              {col.marks.length > 1 ? <span className="sr-only">{col.marks.length}</span> : null}
                            </Link>
                          );
                        })}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-4 border-t border-border px-3 py-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5"><span className="size-3 rounded-full" style={{ background: sevColor.medium }} />{t('legendEvent')}</span>
            <span className="inline-flex items-center gap-1.5"><span className="size-3.5 rounded-full border-2" style={{ borderColor: sevColor.high }} />{t('legendAlert')}</span>
            <span className="inline-flex items-center gap-1.5"><ZoomIn className="size-3.5" aria-hidden />{t('legendZoom')}</span>
          </div>
        </Card>
      )}
    </>
  );
}
