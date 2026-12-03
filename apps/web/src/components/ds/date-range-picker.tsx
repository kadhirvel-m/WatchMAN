'use client';
import { useState } from 'react';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import { DayPicker, type DateRange } from 'react-day-picker';
import { enIN } from 'react-day-picker/locale/en-IN';
import { ta } from 'react-day-picker/locale/ta';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

export interface DateRangeValue {
  from: Date;
  to: Date;
}
export interface DatePreset {
  id: string;
  label: string;
  range: () => DateRangeValue;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999);
export const daysAgo = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d;
};

/** Range picker: presets on the left, calendar on the right; commits when both ends are chosen. */
export function DateRangePicker({ value, onChange, presets, label, className, align = 'start' }: { value: DateRangeValue; onChange: (v: DateRangeValue) => void; presets?: DatePreset[]; label: string; className?: string; align?: 'start' | 'end' }) {
  const t = useTranslations('ds.dates');
  const f = useFormatter();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange | undefined>(undefined);
  const list: DatePreset[] = presets ?? [
    { id: 'today', label: t('today'), range: () => ({ from: startOfDay(new Date()), to: endOfDay(new Date()) }) },
    { id: '7d', label: t('last7'), range: () => ({ from: startOfDay(daysAgo(6)), to: endOfDay(new Date()) }) },
    { id: '30d', label: t('last30'), range: () => ({ from: startOfDay(daysAgo(29)), to: endOfDay(new Date()) }) },
    { id: '90d', label: t('last90'), range: () => ({ from: startOfDay(daysAgo(89)), to: endOfDay(new Date()) }) },
  ];
  const fmt = (d: Date) => f.dateTime(d, { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setDraft(o ? { from: value.from, to: value.to } : undefined);
      }}
    >
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" aria-label={`${label}: ${fmt(value.from)} – ${fmt(value.to)}`} className={cn('tabular justify-start font-normal', className)}>
          <CalendarDays aria-hidden />
          {fmt(value.from)} – {fmt(value.to)}
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} className="flex w-auto flex-col gap-3 p-3 sm:flex-row">
        <ul className="flex flex-row flex-wrap gap-1 sm:w-32 sm:flex-col" aria-label={t('presets')}>
          {list.map((p) => (
            <li key={p.id}>
              <Button
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                onClick={() => {
                  onChange(p.range());
                  setOpen(false);
                }}
              >
                {p.label}
              </Button>
            </li>
          ))}
        </ul>
        <div className="border-border sm:border-s sm:ps-3">
          <DayPicker
            mode="range"
            locale={locale === 'ta' ? ta : enIN}
            selected={draft}
            defaultMonth={value.from}
            disabled={{ after: new Date() }}
            onSelect={(r) => {
              setDraft(r);
              if (r?.from && r.to && r.from.getTime() !== r.to.getTime()) {
                onChange({ from: startOfDay(r.from), to: endOfDay(r.to) });
                setOpen(false);
              }
            }}
            components={{ Chevron: ({ orientation }) => (orientation === 'left' ? <ChevronLeft className="size-4" aria-hidden /> : <ChevronRight className="size-4" aria-hidden />) }}
            classNames={{
              root: 'text-[13px]',
              months: 'relative',
              month_caption: 'flex h-8 items-center justify-center text-[13px] font-medium',
              nav: 'absolute inset-x-0 top-0 flex h-8 items-center justify-between',
              button_previous: 'grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-ring',
              button_next: 'grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-ring',
              month_grid: 'mt-1 border-collapse',
              weekday: 'size-8 text-2xs font-medium text-faint',
              day: 'size-8 p-0 text-center',
              day_button: 'tabular grid size-8 place-items-center rounded-md outline-none hover:bg-surface-3 focus-visible:outline-2 focus-visible:outline-ring',
              today: '[&>button]:font-semibold [&>button]:text-primary',
              selected: '',
              range_start: '[&>button]:!bg-primary [&>button]:!text-primary-foreground rounded-s-md bg-accent',
              range_end: '[&>button]:!bg-primary [&>button]:!text-primary-foreground rounded-e-md bg-accent',
              range_middle: 'bg-accent [&>button]:rounded-none',
              outside: 'text-faint opacity-50',
              disabled: 'opacity-35 [&>button]:pointer-events-none',
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
