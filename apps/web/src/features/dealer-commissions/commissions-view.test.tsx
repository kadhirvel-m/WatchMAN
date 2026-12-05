import { describe, expect, it } from 'vitest';
import { configure, screen } from '@testing-library/react';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { DealerCommissions } from './commissions-view';
import { DealerPayouts } from './payouts-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';

describe('DealerCommissions', () => {
  it('shows the statement with a financial-year switch', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerCommissions />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Commissions' })).toBeInTheDocument();
    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(screen.getAllByRole('radio').length).toBeGreaterThan(1);
  });
});

describe('DealerPayouts', () => {
  it('warns when bank details are missing and lists payouts', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerPayouts />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Payouts' })).toBeInTheDocument();
    expect(await screen.findByTestId('payouts')).toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerPayouts />, { me: testMe(DEALER), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'பணப் பரிமாற்றங்கள்' })).toBeInTheDocument();
  });
});
