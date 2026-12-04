import { describe, expect, it } from 'vitest';
import { configure, screen } from '@testing-library/react';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { DealerOverview, monthKey } from './overview-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';

describe('DealerOverview', () => {
  it('keys months in IST', () => {
    expect(monthKey(Date.parse('2026-01-31T19:00:00Z'))).toBe('2026-02');
    expect(monthKey(Date.parse('2026-01-31T18:00:00Z'))).toBe('2026-01');
    expect(monthKey(Date.parse('2026-03-15T00:00:00Z'), 2)).toBe('2026-01');
  });

  it('shows KPIs and only my linked customers', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerOverview />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Dealer overview' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'My customers' })).toBeInTheDocument();
    expect(await screen.findAllByText('Lakshmi Jewellers')).not.toHaveLength(0);
    expect(screen.queryByText('Kaveri Logistics')).not.toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerOverview />, { me: testMe(DEALER), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'டீலர் கண்ணோட்டம்' })).toBeInTheDocument();
  });
});
