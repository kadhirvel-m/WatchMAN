import { afterEach, describe, expect, it } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { DealerOnboard, slugify } from './onboard-wizard';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';
afterEach(() => localStorage.clear());

describe('slugify', () => {
  it('makes a web-safe slug', () => {
    expect(slugify('Sri Kumaran Thanga Maaligai!')).toMatch(/^sri-kumaran-thanga-maaligai-[a-z0-9]{1,4}$/);
    expect(slugify('நகை')).toMatch(/^tenant-/);
  });
});

describe('DealerOnboard', () => {
  it('walks the steps, saves a draft, reports a taken web address and creates the customer', async () => {
    const user = userEvent.setup();
    actAs(DEALER);
    renderWithProviders(<DealerOnboard />, { me: testMe(DEALER) });
    await user.type(await screen.findByRole('textbox', { name: 'Business' }), 'Lakshmi Jewellers');
    await user.type(screen.getByRole('textbox', { name: 'City' }), 'Madurai');
    await user.clear(screen.getByRole('textbox', { name: 'Account web address' }));
    await user.type(screen.getByRole('textbox', { name: 'Account web address' }), 'lakshmi-jewellers');
    await user.click(screen.getByTestId('onboard-next'));
    await user.type(await screen.findByRole('textbox', { name: 'Owner name' }), 'K. Meenakshi');
    await user.type(screen.getByRole('textbox', { name: 'Owner mobile' }), '9876500011');
    await waitFor(() => expect(localStorage.getItem('wm.dealer.onboard.draft')).toContain('K. Meenakshi'));
    expect(localStorage.getItem('wm.dealer.onboard.draft')).not.toContain('"consent":true');
    await user.click(screen.getByTestId('onboard-next'));
    await user.click(await screen.findByTestId('onboard-next'));
    await user.click(await screen.findByRole('checkbox'));
    await user.click(screen.getByTestId('onboard-submit'));
    expect(await screen.findByText('That web address is already taken. Try another one.')).toBeInTheDocument();

    const slug = screen.getByRole('textbox', { name: 'Account web address' });
    await user.clear(slug);
    await user.type(slug, 'lakshmi-jewellers-madurai');
    for (let i = 0; i < 3; i++) await user.click(await screen.findByTestId('onboard-next'));
    const consent = await screen.findByRole('checkbox');
    if (consent.getAttribute('aria-checked') !== 'true') await user.click(consent);
    await user.click(screen.getByTestId('onboard-submit'));
    await waitFor(() => expect(getTestDb().tenants.some((t) => t.slug === 'lakshmi-jewellers-madurai')).toBe(true));
    await waitFor(() => expect(localStorage.getItem('wm.dealer.onboard.draft')).toBeNull());
  });
});
