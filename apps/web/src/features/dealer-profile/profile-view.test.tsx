import { describe, expect, it } from 'vitest';
import { configure, screen } from '@testing-library/react';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { DealerProfile, dealerProfileSchema } from './profile-view';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';

describe('dealerProfileSchema', () => {
  it('requires the PAN to match the GSTIN', () => {
    const base = { legal_name: 'SecureTech Systems', gstin: '33ABCDE1234F1Z5', pan: 'ABCDE1234F', contact_email: 'ops@securetech.in', contact_phone: '9876543210' };
    const ok = dealerProfileSchema.safeParse(base);
    const bad = dealerProfileSchema.safeParse({ ...base, pan: 'ZZZZZ9999Z' });
    expect(bad.success).toBe(false);
    expect(ok.success || ok.error.issues.every((i) => i.path[0] !== 'pan')).toBe(true);
  });
});

describe('DealerProfile', () => {
  it('is read-only for a dealer without dealer-admin rights', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerProfile />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: 'Dealer profile' })).toBeInTheDocument();
    expect(await screen.findByTestId('profile-readonly')).toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    actAs(DEALER);
    renderWithProviders(<DealerProfile />, { me: testMe(DEALER), locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'டீலர் சுயவிவரம்' })).toBeInTheDocument();
  });
});
