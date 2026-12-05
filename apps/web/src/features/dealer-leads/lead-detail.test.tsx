import { describe, expect, it } from 'vitest';
import { configure, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { LeadDetail } from './lead-detail';
import { leadSchema, fromLocalInput, toLocalInput } from './lead-form';

// These screens chain several mock requests; allow for a loaded CI worker.
configure({ asyncUtilTimeout: 4000 });

const DEALER = '00000000-0000-4000-8009-000000000009';
const LEAD = '00000000-0000-4000-8044-000000000001';

describe('lead form helpers', () => {
  it('needs a phone or an email and round-trips local date inputs', () => {
    expect(leadSchema.safeParse({ business_name: 'Kovai Gold', vertical: 'jewellery', status: 'new', phone: '', email: '' }).success).toBe(false);
    const iso = '2026-12-04T05:30:00.000Z';
    expect(fromLocalInput(toLocalInput(iso))).toBe(iso);
  });
});

describe('LeadDetail', () => {
  it('shows the lead, links to conversion and advances the stage', async () => {
    const user = userEvent.setup();
    actAs(DEALER);
    renderWithProviders(<LeadDetail id={LEAD} />, { me: testMe(DEALER) });
    expect(await screen.findByRole('heading', { name: /Thangamayil Jewellery/ })).toBeInTheDocument();
    expect(screen.getByTestId('lead-convert')).toHaveAttribute('href', `/dealer/onboard?lead=${LEAD}`);
    await user.click(screen.getByRole('button', { name: /Proposal/ }));
    await waitFor(() => expect(getTestDb().dealerLeads.find((l) => l.id === LEAD)?.status).toBe('proposal'));
  });

  it('shows not found for a lead of another dealer', async () => {
    actAs(DEALER);
    renderWithProviders(<LeadDetail id="00000000-0000-4000-8044-000000000999" />, { me: testMe(DEALER) });
    expect(await screen.findByText('Lead not found')).toBeInTheDocument();
  });
});
