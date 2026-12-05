import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb, server } from '@/test/msw';
import { bucketize, median, periodStats, type AlertPoint } from './alert-history';
import { DashboardView } from './dashboard-view';

const LAKSHMI = '00000000-0000-4000-8001-000000000001';
const KAVERI_OWNER = '00000000-0000-4000-8009-000000000008';

describe('alert history aggregation', () => {
  const now = Date.UTC(2026, 11, 2, 12, 0, 0);
  const p = (minsAgo: number, severity: AlertPoint['severity'], status = 'acknowledged', ack: number | null = 60): AlertPoint => ({ id: `${minsAgo}`, at: now - minsAgo * 60_000, severity, status, siteId: null, cameraId: null, ruleId: 'r', ackSeconds: ack });
  const points = [p(10, 'critical'), p(20, 'high', 'false_alarm', 30), p(70, 'high', 'open', null), p(60 * 30, 'low')];

  it('buckets by hour for 24h, counts severities and ignores points outside the window', () => {
    const b = bucketize(points, '24h', now);
    expect(b).toHaveLength(24);
    expect(b.at(-1)).toMatchObject({ total: 2, by: { critical: 1, high: 1 }, falseAlarms: 1 });
    expect(b.at(-2)!.total).toBe(1);
    expect(b.reduce((s, x) => s + x.total, 0)).toBe(3);
  });

  it('computes period stats and the previous period via an offset', () => {
    const cur = periodStats(bucketize(points, '24h', now));
    expect(cur.total).toBe(3);
    expect(cur.falseRate).toBeCloseTo(1 / 3);
    expect(cur.medianAck).toBe(45);
    const prev = periodStats(bucketize(points, '24h', now, 86_400_000));
    expect(prev.total).toBe(1);
    expect(periodStats(bucketize([], '7d', now)).falseRate).toBeNull();
  });

  it('median handles odd, even and empty input', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe('Operations dashboard', () => {
  it('shows KPIs, the triage queue sorted by severity, site health and the jewellery block', async () => {
    renderWithProviders(<DashboardView />);
    expect(screen.getByRole('heading', { level: 1, name: 'Live dashboard' })).toBeInTheDocument();
    const cards = await screen.findAllByTestId('alert-card');
    expect(cards).toHaveLength(5);
    expect(cards[0]).toHaveAttribute('data-severity', 'critical');
    expect(cards.at(-1)).toHaveAttribute('data-severity', 'low');
    const kpis = screen.getByRole('region', { name: 'Key numbers' });
    await waitFor(() => expect(within(kpis).getByText('14')).toBeInTheDocument()); // cameras up of 16
    expect(within(kpis).getByText('1 offline · 1 blocked')).toBeInTheDocument();
    expect(await screen.findByText('Anna Nagar Showroom')).toBeInTheDocument();
    expect(await screen.findByTestId('vertical-jewellery')).toBeInTheDocument();
    expect(screen.queryByTestId('vertical-logistics')).toBeNull();
    expect((await screen.findAllByTestId('wall-tile')).length).toBe(4);
  });

  it('acknowledges inline from the triage list (optimistic, then committed after the undo window)', async () => {
    const user = userEvent.setup();
    renderWithProviders(<DashboardView />);
    const first = (await screen.findAllByTestId('alert-card'))[0]!;
    await user.click(within(first).getByRole('button', { name: 'OK, seen' }));
    await waitFor(() => expect(screen.getAllByTestId('alert-card')).toHaveLength(4));
    // nothing is sent yet: the 5-second undo window is still open
    expect(getTestDb().alerts.filter((a) => a.tenant_id === LAKSHMI && a.status === 'open')).toHaveLength(5);
  });

  it('switches the range', async () => {
    const user = userEvent.setup();
    renderWithProviders(<DashboardView />);
    await screen.findAllByTestId('alert-card');
    await user.click(screen.getByRole('radio', { name: '7d' }));
    expect(await screen.findByText('Alerts · 7d')).toBeInTheDocument();
    expect(screen.getAllByText('Last 7 days').length).toBeGreaterThan(0);
  });

  it('renders the logistics block for a logistics tenant', async () => {
    actAs(KAVERI_OWNER);
    renderWithProviders(<DashboardView />, { me: testMe(KAVERI_OWNER) });
    expect(await screen.findByTestId('vertical-logistics')).toBeInTheDocument();
    expect((await screen.findAllByText('Smoke detected near Dock 3')).length).toBeGreaterThan(0);
    expect(await screen.findByText('Latest at the gate')).toBeInTheDocument();
    expect(screen.queryByTestId('vertical-jewellery')).toBeNull();
  });

  it('shows the all-clear state when nothing is open, in Tamil', async () => {
    getTestDb().alerts.forEach((a) => {
      if (a.status === 'open') a.status = 'acknowledged';
    });
    renderWithProviders(<DashboardView />, { locale: 'ta' });
    expect(await screen.findByText('எல்லாம் சரி')).toBeInTheDocument();
  });

  it('shows an error with retry when alerts cannot be loaded', async () => {
    server.use(http.get('*/api/v1/alerts', () => HttpResponse.json({ title: 'server', status: 503 }, { status: 503 })));
    renderWithProviders(<DashboardView />);
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThan(0));
  });
});
