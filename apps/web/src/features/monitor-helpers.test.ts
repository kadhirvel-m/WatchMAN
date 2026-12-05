import { describe, expect, it } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { heatGrid, pctDelta } from './insights/footfall-view';
import { shiftGap } from './insights/headcount-view';
import { overallMedian } from './insights/service-times-view';
import { rankBranches } from './insights/branches-view';
import { lastMonth } from './insights/certificates-view';
import { complianceTone } from './operations/patrol-view';
import { clipWindow } from './billing-exceptions/billing-exception-detail';
import { applyReview, type BillingException } from './billing-exceptions/billing-exceptions-view';
import { entrySchema } from './watchlist/watchlist-view';
import { crimeSchema, splitPlates } from './watchlist/crime-network-view';
import { isRefusal } from './assistant/assistant-view';
import { bucketMarks, type Mark } from './events/event-timeline';
import { kindAllowed } from './reports/report-detail';
import { rangeQuery, type RangeWindow } from './monitor-shared/range';

describe('insights helpers', () => {
  it('heatGrid buckets hourly entries by IST weekday and hour', () => {
    // 2026-12-07 is a Monday; 04:30Z = 10:00 IST
    const g = heatGrid([
      { start: '2026-12-07T04:30:00Z', entries: 5 },
      { start: '2026-12-07T04:30:00Z', entries: 3 },
      { start: '2026-12-06T20:00:00Z', entries: 2 }, // Mon 01:30 IST
    ]);
    expect(g[0]!.get(10)).toBe(8);
    expect(g[0]!.get(1)).toBe(2);
    expect(g[6]!.size).toBe(0);
  });

  it('pctDelta is null without a previous period', () => {
    expect(pctDelta(120, 100)).toBeCloseTo(0.2);
    expect(pctDelta(5, 0)).toBeNull();
    expect(pctDelta(5, null)).toBeNull();
  });

  it('shiftGap compares rounded average headcount with the roster claim', () => {
    expect(shiftGap({ avg: 4.6, claimed: 6 })).toBe(-1);
    expect(shiftGap({ avg: 3, claimed: null })).toBeNull();
  });

  it('overallMedian is the visit-weighted median greet time', () => {
    expect(overallMedian([{ visits: 10, median_greet_s: 30 }, { visits: 1, median_greet_s: 300 }, { visits: 0, median_greet_s: 1 }])).toBe(30);
    expect(overallMedian([{ visits: 2, median_greet_s: null }])).toBeNull();
  });

  it('rankBranches shares places on ties', () => {
    const r = rankBranches([{ id: 'a', score: 80 }, { id: 'b', score: 95 }, { id: 'c', score: 80 }]);
    expect(r.map((x) => [x.id, x.place])).toEqual([['b', 1], ['a', 2], ['c', 2]]);
  });

  it('lastMonth is the previous IST calendar month', () => {
    expect(lastMonth(Date.parse('2026-12-04T10:00:00Z'))).toBe('2026-11');
    expect(lastMonth(Date.parse('2026-12-31T19:00:00Z'))).toBe('2026-12'); // already Jan 1 in IST
  });
});

describe('operations helpers', () => {
  it('complianceTone thresholds', () => {
    expect(complianceTone(95)).toBe('success');
    expect(complianceTone(75)).toBe('warning');
    expect(complianceTone(40)).toBe('danger');
    expect(complianceTone(null)).toBe('neutral');
  });
});

describe('billing exception helpers', () => {
  it('clipWindow defaults to ±2 min around the bill and corrects the DVR clock offset', () => {
    expect(clipWindow({ bill_at: '2026-12-01T10:00:00Z', clock_offset_s: 30 })).toEqual({ from: '2026-12-01T09:58:30.000Z', to: '2026-12-01T10:02:30.000Z' });
    expect(clipWindow({ bill_at: '2026-12-01T10:00:00Z', clip_from: '2026-12-01T09:59:00Z', clip_to: '2026-12-01T10:01:00Z' })).toEqual({ from: '2026-12-01T09:59:00.000Z', to: '2026-12-01T10:01:00.000Z' });
  });

  it('applyReview patches cached lists and details optimistically', () => {
    const qc = new QueryClient();
    const row = { id: 'x', status: 'new' } as BillingException;
    qc.setQueryData(['billing-exceptions', 'list', {}], [row, { ...row, id: 'y' }]);
    qc.setQueryData(['billing-exceptions', 'one', 'x'], row);
    applyReview(qc, ['x'], 'flagged');
    expect(qc.getQueryData<BillingException[]>(['billing-exceptions', 'list', {}])!.map((r) => r.status)).toEqual(['flagged', 'new']);
    expect(qc.getQueryData<BillingException>(['billing-exceptions', 'one', 'x'])!.status).toBe('flagged');
  });
});

describe('watchlist and crime network forms', () => {
  it('entrySchema needs a linked case, a reason and a 1–90 day expiry', () => {
    const ok = { label: 'Red helmet rider', incident_id: '00000000-0000-4000-8000-000000000001', reason: 'Seen at counter twice', expires_days: '30' };
    expect(entrySchema.safeParse(ok).success).toBe(true);
    expect(entrySchema.safeParse({ ...ok, expires_days: '120' }).success).toBe(false);
    expect(entrySchema.safeParse({ ...ok, incident_id: 'nope' }).success).toBe(false);
  });

  it('crimeSchema validates Indian number plates', () => {
    const ok = { title: 'Chain snatching', body: 'Two riders on a black bike near the market.', plates: 'TN 09 AB 1234, tn10c55' };
    expect(crimeSchema.safeParse(ok).success).toBe(true);
    expect(crimeSchema.safeParse({ ...ok, plates: 'NOT A PLATE' }).success).toBe(false);
    expect(splitPlates(' tn 09  ab 1234 ,, KA01X1 ')).toEqual(['TN 09 AB 1234', 'KA01X1']);
  });
});

describe('assistant, timeline, reports and range helpers', () => {
  it('isRefusal spots refusals in English and Tamil', () => {
    expect(isRefusal("Sorry, I can't help with that.")).toBe(true);
    expect(isRefusal('அதை என்னால் சொல்ல முடியாது')).toBe(true);
    expect(isRefusal('3 cameras were offline yesterday.')).toBe(false);
  });

  it('bucketMarks groups marks into columns and keeps the worst severity', () => {
    const m = (id: string, at: number, severity: string): Mark => ({ id, at, kind: 'event', severity, label: id, href: '#' });
    const cols = bucketMarks([m('a', 1, 'low'), m('b', 2, 'critical'), m('c', 55, 'info'), m('d', 200, 'high')], 0, 100, 10);
    expect(cols).toHaveLength(2);
    expect(cols.find((c) => c.i === 0)!.worst.id).toBe('b');
    expect(cols.find((c) => c.i === 5)!.pct).toBeCloseTo(55);
  });

  it('kindAllowed keeps vertical reports to their vertical', () => {
    expect(kindAllowed('jewellery', 'jewellery')).toBe(true);
    expect(kindAllowed('logistics', 'jewellery')).toBe(false);
    expect(kindAllowed('claims', 'logistics')).toBe(true);
    expect(kindAllowed('bogus', 'logistics')).toBe(false);
  });

  it('rangeQuery picks the current or previous window and the site', () => {
    const w = { from: 'a', to: 'b', prevFrom: 'p', prevTo: 'q', bucket: 'day', site: 's1' } as unknown as RangeWindow;
    expect(rangeQuery(w)).toEqual({ from: 'a', to: 'b', bucket: 'day', site_id: 's1' });
    expect(rangeQuery({ ...w, site: '' }, true)).toEqual({ from: 'p', to: 'q', bucket: 'day' });
  });
});
