import { describe, expect, it } from 'vitest';
import { configure, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { DealerCustomersList } from './customers-view';
import { CustomerDetail } from './customer-detail';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';

describe('DealerCustomersList', () => {
  it('lists only the customers this dealer onboarded', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerCustomersList />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Customers' })).toBeInTheDocument();
    expect(await screen.findByText('Lakshmi Jewellers')).toBeInTheDocument();
    expect(screen.queryByText('Kaveri Logistics')).not.toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerCustomersList />, { me: testMe(DEALER), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'வாடிக்கையாளர்கள்' })).toBeInTheDocument();
  });
});

describe('CustomerDetail', () => {
  it('shows site health and degrades recorder health and invitations the dealer may not use', async () => {
    const user = userEvent.setup();
    actAs(DEALER);
    renderWithProviders(<CustomerDetail id={TENANT_LAKSHMI} />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Lakshmi Jewellers' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Recorder health' }));
    expect(await screen.findByText('Detailed DVR health is not shared with dealers')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Team' }));
    await user.type(screen.getByRole('textbox', { name: 'Full name' }), 'Priya Raman');
    await user.type(screen.getByRole('textbox', { name: 'Mobile' }), '9876512345');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByTestId('invite-denied')).toBeInTheDocument();
  });
});
