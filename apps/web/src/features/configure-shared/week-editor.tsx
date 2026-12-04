'use client';
/**
 * Weekly time-window editor (site hours, arming schedules, quiet hours, schedules) and a special-days /
 * holiday list. Windows use ISO days 1..7 and 24-hour HH:MM; an end at or before the start runs past
 * midnight into the next day. The compact `Window[]` form ({days, start, end}) is what the API stores.
 */
import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { Plus, Trash2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button, IconButton } from '@/components/ds/button';
import { Checkbox } from '@/components/ds/controls';
import { Input } from '@/components/ds/input';
import { crossesMidnight, hhmmToMin, ISO_DAYS, useDayNames } from './ui';

export interface Window {
  days: number[];
  start: string;
  end: string;
}
export interface DaySlot {
  day: number;
  start: string;
  end: string;
}
export interface SpecialDay {
  date: string;
  closed: boolean;
  start?: string;
  end?: string;
  note?: string;
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isHhmm = (s: string) => HHMM.test(s);

export const expandWindows = (ws: readonly Window[]): DaySlot[] =>
  ws.flatMap((w) => w.days.map((d) => ({ day: d, start: w.start, end: w.end }))).sort((a, b) => a.day - b.day || hhmmToMin(a.start) - hhmmToMin(b.start));

/** Group identical start/end pairs back into {days[]} windows. */
export function compressSlots(slots: readonly DaySlot[]): Window[] {
  const map = new Map<string, number[]>();
  for (const s of slots) {
    const k = `${s.start}-${s.end}`;
    map.set(k, [...(map.get(k) ?? []), s.day]);
  }
  return [...map.entries()].map(([k, days]) => {
    const [start, end] = k.split('-') as [string, string];
    return { days: [...new Set(days)].sort(), start, end };
  });
}

/** Minutes of the week covered (overnight windows counted fully). */
export function weeklyMinutes(slots: readonly DaySlot[]) {
  return slots.reduce((sum, s) => {
    const a = hhmmToMin(s.start);
    const b = hhmmToMin(s.end);
    return sum + (b > a ? b - a : 1440 - a + b);
  }, 0);
}

export type SlotIssue = { day: number; index: number; code: 'invalidTime' | 'sameTime' | 'overlap' };

/** Per-day validation: valid times, start ≠ end, no overlaps (including spill-over from the day before). */
export function validateSlots(slots: readonly DaySlot[]): SlotIssue[] {
  const out: SlotIssue[] = [];
  const byDay = (d: number) => slots.map((s, i) => ({ ...s, i })).filter((s) => s.day === d);
  for (const d of ISO_DAYS) {
    const rows = byDay(d);
    const ranges: { a: number; b: number; i: number }[] = [];
    rows.forEach((s) => {
      if (!isHhmm(s.start) || !isHhmm(s.end)) return out.push({ day: d, index: s.i, code: 'invalidTime' });
      if (s.start === s.end) return out.push({ day: d, index: s.i, code: 'sameTime' });
      const a = hhmmToMin(s.start);
      const b = hhmmToMin(s.end);
      ranges.push({ a, b: b > a ? b : 1440, i: s.i });
    });
    const prev = byDay(d === 1 ? 7 : d - 1).filter((s) => isHhmm(s.start) && isHhmm(s.end) && crossesMidnight(s.start, s.end) && s.start !== s.end);
    prev.forEach((s) => ranges.push({ a: 0, b: hhmmToMin(s.end), i: -1 }));
    ranges.sort((x, y) => x.a - y.a);
    for (let k = 1; k < ranges.length; k++) {
      if (ranges[k]!.a < ranges[k - 1]!.b) {
        const idx = ranges[k]!.i >= 0 ? ranges[k]!.i : ranges[k - 1]!.i;
        if (idx >= 0 && !out.some((o) => o.index === idx)) out.push({ day: d, index: idx, code: 'overlap' });
      }
    }
  }
  return out;
}

export const PRESETS: Record<'always' | 'shop' | 'night', DaySlot[]> = {
  always: ISO_DAYS.map((d) => ({ day: d, start: '00:00', end: '23:59' })),
  shop: [1, 2, 3, 4, 5, 6].map((d) => ({ day: d, start: '10:00', end: '21:00' })),
  night: ISO_DAYS.map((d) => ({ day: d, start: '21:00', end: '09:00' })),
};

/** One row per day with editable windows and a 24-hour bar. */
export function WeekEditor({ value, onChange, disabled, presets = true, label, testId }: { value: DaySlot[]; onChange: (v: DaySlot[]) => void; disabled?: boolean; presets?: boolean; label?: string; testId?: string }) {
  const t = useTranslations('cfgCommon.week');
  const days = useDayNames();
  const uid = useId();
  const issues = validateSlots(value);
  const issueOf = (i: number) => issues.find((x) => x.index === i);
  const set = (i: number, patch: Partial<DaySlot>) => onChange(value.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const add = (day: number) => {
    const last = value.filter((s) => s.day === day).pop();
    onChange([...value, last ? { day, start: last.end, end: last.end === '23:59' ? '23:59' : '23:59' } : { day, start: '10:00', end: '21:00' }]);
  };
  const copyMonday = (targets: number[]) => {
    const mon = value.filter((s) => s.day === 1);
    onChange([...value.filter((s) => s.day === 1 || !targets.includes(s.day)), ...targets.flatMap((d) => mon.map((m) => ({ ...m, day: d })))].sort((a, b) => a.day - b.day));
  };
  const hours = Math.round(weeklyMinutes(value) / 60);

  return (
    <div className="grid gap-3" data-testid={testId} role="group" aria-label={label ?? t('label')}>
      {presets && !disabled ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="xs" variant="secondary" onClick={() => onChange(PRESETS.shop)}>{t('presetShop')}</Button>
          <Button size="xs" variant="secondary" onClick={() => onChange(PRESETS.night)}>{t('presetNight')}</Button>
          <Button size="xs" variant="secondary" onClick={() => onChange(PRESETS.always)}>{t('preset247')}</Button>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <Button size="xs" variant="ghost" onClick={() => copyMonday([2, 3, 4, 5, 6])}>{t('copyToWeekdays')}</Button>
          <Button size="xs" variant="ghost" onClick={() => copyMonday([2, 3, 4, 5, 6, 7])}>{t('copyToAll')}</Button>
          <Button size="xs" variant="ghost" onClick={() => onChange([])}>{t('clear')}</Button>
          <span className="ms-auto text-xs text-muted-foreground tabular">{t('summaryHours', { hours })}</span>
        </div>
      ) : (
        <span className="text-xs text-muted-foreground tabular">{t('summaryHours', { hours })}</span>
      )}
      <ul className="grid gap-1.5">
        {ISO_DAYS.map((d) => {
          const rows = value.map((s, i) => ({ s, i })).filter((x) => x.s.day === d);
          return (
            <li key={d} className="grid gap-2 rounded-lg border border-border bg-surface-2/40 p-2 sm:grid-cols-[6.5rem_1fr]">
              <div className="flex items-center justify-between gap-2 sm:flex-col sm:items-start sm:justify-center">
                <span className="text-[13px] font-medium">{days.long(d)}</span>
                <DayBar slots={value} day={d} label={t('timeline')} />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {rows.length === 0 ? <span className="text-xs text-faint">{t('closedAllDay')}</span> : null}
                {rows.map(({ s, i }) => {
                  const issue = issueOf(i);
                  const errId = `${uid}-e${i}`;
                  return (
                    <div key={i} className="grid gap-1">
                      <div className={cn('flex items-center gap-1 rounded-md border bg-surface px-1.5 py-1', issue ? 'border-destructive/60' : 'border-border')}>
                        <label className="sr-only" htmlFor={`${uid}-s${i}`}>{`${days.long(d)} ${t('start')}`}</label>
                        <Input id={`${uid}-s${i}`} type="time" value={s.start} disabled={disabled} onChange={(e) => set(i, { start: e.target.value })} className="h-7 w-[6.5rem] border-0 bg-transparent px-1 tabular" aria-invalid={issue ? true : undefined} aria-describedby={issue ? errId : undefined} />
                        <span aria-hidden className="text-faint">–</span>
                        <label className="sr-only" htmlFor={`${uid}-n${i}`}>{`${days.long(d)} ${t('end')}`}</label>
                        <Input id={`${uid}-n${i}`} type="time" value={s.end} disabled={disabled} onChange={(e) => set(i, { end: e.target.value })} className="h-7 w-[6.5rem] border-0 bg-transparent px-1 tabular" aria-invalid={issue ? true : undefined} aria-describedby={issue ? errId : undefined} />
                        {isHhmm(s.start) && isHhmm(s.end) && crossesMidnight(s.start, s.end) && s.start !== s.end ? <span className="whitespace-nowrap rounded bg-info-bg px-1 text-[10px] text-info">{t('overnight')}</span> : null}
                        {!disabled ? (
                          <IconButton size="xs" variant="ghost" label={t('removeWindow', { day: days.short(d), start: s.start, end: s.end })} onClick={() => onChange(value.filter((_, k) => k !== i))}>
                            <X />
                          </IconButton>
                        ) : null}
                      </div>
                      {issue ? <p id={errId} role="alert" className="text-[11px] text-destructive">{issue.code === 'overlap' ? t('overlap', { day: days.short(d) }) : t(issue.code)}</p> : null}
                    </div>
                  );
                })}
                {!disabled ? (
                  <Button size="xs" variant="ghost" onClick={() => add(d)} aria-label={`${t('addWindow')} — ${days.long(d)}`}>
                    <Plus aria-hidden />
                    <span className="hidden sm:inline">{t('addWindow')}</span>
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 24-hour bar for one day (overnight spill-over from the previous day shown at the start). */
export function DayBar({ slots, day, label, className }: { slots: readonly DaySlot[]; day: number; label: string; className?: string }) {
  const segs: [number, number][] = [];
  for (const s of slots) {
    if (!isHhmm(s.start) || !isHhmm(s.end) || s.start === s.end) continue;
    const a = hhmmToMin(s.start);
    const b = hhmmToMin(s.end);
    if (s.day === day) segs.push([a, b > a ? b : 1440]);
    if (s.day === (day === 1 ? 7 : day - 1) && b <= a) segs.push([0, b]);
  }
  return (
    <div className={cn('relative h-2 w-24 overflow-hidden rounded-full bg-inset', className)} role="img" aria-label={label}>
      {segs.map(([a, b], i) => (
        <span key={i} className="absolute inset-y-0 rounded-full bg-primary/80" style={{ insetInlineStart: `${(a / 1440) * 100}%`, width: `${((b - a) / 1440) * 100}%` }} />
      ))}
    </div>
  );
}

/** Whole-week overview: 7 rows × 24 h. */
export function WeekOverview({ slots, className }: { slots: readonly DaySlot[]; className?: string }) {
  const t = useTranslations('cfgCommon.week');
  const days = useDayNames();
  return (
    <div className={cn('grid gap-1', className)}>
      {ISO_DAYS.map((d) => (
        <div key={d} className="grid grid-cols-[2.5rem_1fr] items-center gap-2 text-[11px] text-muted-foreground">
          <span>{days.short(d)}</span>
          <DayBar slots={slots} day={d} label={`${days.long(d)} — ${t('timeline')}`} className="h-2.5 w-full" />
        </div>
      ))}
      <div className="grid grid-cols-[2.5rem_1fr] gap-2 text-[10px] text-faint tabular" aria-hidden>
        <span />
        <div className="flex justify-between"><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
      </div>
    </div>
  );
}

export function SpecialDaysEditor({ value, onChange, disabled }: { value: SpecialDay[]; onChange: (v: SpecialDay[]) => void; disabled?: boolean }) {
  const t = useTranslations('cfgCommon.holidays');
  const uid = useId();
  const today = new Date().toISOString().slice(0, 10);
  const set = (i: number, patch: Partial<SpecialDay>) => onChange(value.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const dupes = new Set(value.map((v) => v.date).filter((d, i, a) => d && a.indexOf(d) !== i));
  return (
    <div className="@container grid min-w-0 gap-2">
      {value.length === 0 ? <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">{t('empty')}</p> : null}
      <ul className="grid gap-1.5">
        {value.map((s, i) => (
          <li key={i} className={cn('grid min-w-0 gap-2 rounded-lg border border-border p-2 @xl:grid-cols-[9rem_auto_1fr_auto] @xl:items-center', s.date && s.date < today && 'opacity-60')}>
            <div className="grid gap-0.5">
              <label htmlFor={`${uid}-d${i}`} className="sr-only">{t('date')}</label>
              <Input id={`${uid}-d${i}`} type="date" value={s.date} disabled={disabled} onChange={(e) => set(i, { date: e.target.value })} className="h-8" aria-invalid={dupes.has(s.date) ? true : undefined} />
              {dupes.has(s.date) ? <span role="alert" className="text-[11px] text-destructive">{t('duplicate')}</span> : null}
            </div>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={s.closed} disabled={disabled} onCheckedChange={(v) => set(i, v ? { closed: true } : { closed: false, start: s.start ?? '12:00', end: s.end ?? '21:00' })} />
              {t('closed')}
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {!s.closed ? (
                <>
                  <label className="sr-only" htmlFor={`${uid}-s${i}`}>{t('special')}</label>
                  <Input id={`${uid}-s${i}`} type="time" value={s.start ?? ''} disabled={disabled} onChange={(e) => set(i, { start: e.target.value })} className="h-8 w-28 tabular" />
                  <span aria-hidden>–</span>
                  <Input aria-label={t('special')} type="time" value={s.end ?? ''} disabled={disabled} onChange={(e) => set(i, { end: e.target.value })} className="h-8 w-28 tabular" />
                </>
              ) : null}
              <Input aria-label={t('note')} placeholder={t('note')} value={s.note ?? ''} disabled={disabled} maxLength={80} onChange={(e) => set(i, { note: e.target.value })} className="h-8 min-w-32 flex-1" />
            </div>
            {!disabled ? (
              <IconButton size="sm" variant="ghost" label={t('remove', { date: s.date || '—' })} onClick={() => onChange(value.filter((_, k) => k !== i))}>
                <Trash2 />
              </IconButton>
            ) : null}
          </li>
        ))}
      </ul>
      {!disabled ? (
        <Button size="sm" variant="secondary" className="justify-self-start" onClick={() => onChange([...value, { date: '', closed: true }])}>
          <Plus aria-hidden />
          {t('add')}
        </Button>
      ) : null}
    </div>
  );
}

export const validSpecialDays = (v: readonly SpecialDay[]) => v.every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s.date) && (s.closed || (isHhmm(s.start ?? '') && isHhmm(s.end ?? '')))) && new Set(v.map((s) => s.date)).size === v.length;
