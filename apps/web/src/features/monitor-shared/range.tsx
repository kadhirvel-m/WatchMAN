'use client';
/**
 * Shared range + site controls for the insight screens (footfall, headcount, time to greet, branches, …).
 * The range lives in the URL (`?range=7d&site=…`) so a link reproduces the view. Windows are whole IST days, aligned
 * to IST midnight so query keys stay stable while `now` ticks; the analytics gateway caps a window at 93 days.
 */
import { parseAsString, parseAsStringLiteral, useQueryStates } from 'nuqs';
import { useNow, useTranslations } from 'next-intl';
import { useSites } from '@/lib/api/hooks';
import { Select } from '@/components/ds/select';
import { SegmentedControl } from '@/components/ds/tabs';
import { DAY, istMidnight } from './format';

export const RANGES = ['today', '7d', '30d', '90d'] as const;
export type RangeKey = (typeof RANGES)[number];
const SPAN: Record<RangeKey, number> = { today: 1, '7d': 7, '30d': 30, '90d': 90 };

export interface RangeWindow {
  range: RangeKey;
  site: string;
  from: string;
  to: string;
  /** previous equal-length window, for "vs last period" */
  prevFrom: string;
  prevTo: string;
  bucket: 'hour' | 'day';
  days: number;
  setRange: (r: RangeKey) => void;
  setSite: (s: string) => void;
}

export function useRangeWindow(defaultRange: RangeKey = '7d', allowed: readonly RangeKey[] = RANGES): RangeWindow {
  const now = useNow({ updateInterval: 5 * 60_000 }).getTime();
  const [s, setS] = useQueryStates({ range: parseAsStringLiteral(allowed).withDefault(defaultRange), site: parseAsString.withDefault('') }, { history: 'replace', clearOnDefault: true });
  const days = SPAN[s.range];
  const end = istMidnight(now) + DAY;
  const start = end - days * DAY;
  return {
    range: s.range,
    site: s.site,
    from: new Date(start).toISOString(),
    to: new Date(Math.min(end, Math.ceil(now / 3_600_000) * 3_600_000)).toISOString(),
    prevFrom: new Date(start - days * DAY).toISOString(),
    prevTo: new Date(start).toISOString(),
    bucket: days <= 1 ? 'hour' : 'day',
    days,
    setRange: (range) => void setS({ range }),
    setSite: (site) => void setS({ site }),
  };
}

/** `{from, to, site_id?, bucket}` for an analytics query. */
export const rangeQuery = (w: RangeWindow, prev = false) => ({ from: prev ? w.prevFrom : w.from, to: prev ? w.prevTo : w.to, bucket: w.bucket, ...(w.site ? { site_id: w.site } : {}) });

export function RangeControls({ w, allowed = RANGES, sites = true }: { w: RangeWindow; allowed?: readonly RangeKey[]; sites?: boolean }) {
  const t = useTranslations('monShared');
  const siteList = useSites();
  return (
    <div className="flex flex-wrap items-end gap-3">
      <SegmentedControl label={t('range')} value={w.range} onValueChange={w.setRange} options={allowed.map((r) => ({ value: r, label: t(`ranges.${r}`) }))} />
      {sites ? (
        <div className="w-52 max-w-full">
          <Select size="sm" label={t('site')} value={w.site || 'all'} onValueChange={(v) => w.setSite(v === 'all' ? '' : v)} options={[{ value: 'all', label: t('allSites') }, ...(siteList.data ?? []).map((x) => ({ value: x.id ?? '', label: x.name ?? '' }))]} />
        </div>
      ) : null}
    </div>
  );
}
