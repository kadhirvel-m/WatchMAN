import { describe, expect, it } from 'vitest';
import { configure, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { DealerSupport } from './support-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';

describe('DealerSupport', () => {
  it('raises a ticket on behalf of a customer', async () => {
    const user = userEvent.setup();
    actAs(DEALER);
    renderWithProviders(<DealerSupport />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Dealer support' })).toBeInTheDocument();
    await user.click(screen.getByTestId('ticket-new'));
    const sheet = await screen.findByRole('dialog');
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Customer' }), TENANT_LAKSHMI);
    await user.type(within(sheet).getByRole('textbox', { name: 'What is wrong?' }), 'Counter 2 camera blurry since rain');
    await user.click(within(sheet).getByTestId('ticket-save'));
    await waitFor(() => expect(getTestDb().tickets.some((x) => x.subject === 'Counter 2 camera blurry since rain')).toBe(true));
  });

  it('renders in Tamil', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerSupport />, { me: testMe(DEALER), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'டீலர் உதவி' })).toBeInTheDocument();
  });
});
