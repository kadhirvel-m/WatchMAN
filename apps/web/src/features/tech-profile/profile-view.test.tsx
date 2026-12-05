import { afterEach, describe, expect, it } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { TechProfile, parseAvailability, techProfileSchema } from './profile-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const TECH = '00000000-0000-4000-8009-000000000010';
afterEach(() => localStorage.clear());

describe('tech profile helpers', () => {
  it('validates the display name and parses stored availability', () => {
    expect(techProfileSchema.safeParse({ display_name: 'B' }).success).toBe(false);
    expect(techProfileSchema.safeParse({ display_name: 'Bala' }).success).toBe(true);
    expect(parseAvailability(null)).toEqual({ available: true, until: null });
    expect(parseAvailability('{"available":false,"until":"2026-12-10"}')).toEqual({ available: false, until: '2026-12-10' });
    expect(parseAvailability('not json')).toEqual({ available: true, until: null });
  });
});

describe('TechProfile', () => {
  it('saves the display name and marks me away', async () => {
    const user = userEvent.setup();
    actAs(TECH);
    renderWithProviders(<TechProfile />, { me: testMe(TECH) });
    const name = await screen.findByRole('textbox', { name: 'Display name' });
    await user.clear(name);
    await user.type(name, 'Bala S');
    await user.click(screen.getByTestId('profile-save'));
    await waitFor(() => expect(getTestDb().users.find((u) => u.id === TECH)?.full_name).toBe('Bala S'));

    await user.click(screen.getByTestId('availability'));
    expect(screen.getByText('Away')).toBeInTheDocument();
    expect(localStorage.getItem(`wm.tech.availability.${TECH}`)).toContain('"available":false');
  });

  it('renders in Tamil', async () => {
    actAs(TECH);
    renderWithProviders(<TechProfile />, { me: testMe(TECH), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'என் சுயவிவரம்' })).toBeInTheDocument();
  });
});
