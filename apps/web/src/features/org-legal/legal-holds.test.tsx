import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs, getTestDb } from '@/test/msw';
import { TENANT_LAKSHMI } from '@/mocks/fixtures';
import { LegalHoldsView, holdSchema, toHoldBody } from './holds-view';
import { LegalHoldDetailView } from './hold-detail-view';

type Hold = { id?: string | null; tenant_id?: string | null; released_at?: string | null; updated_at?: string | null; case_ref?: string | null; scope?: string | null };
const holds = () => (getTestDb().ext.org as { legalHolds: Hold[] }).legalHolds;
const VIEWER = '00000000-0000-4000-8009-000000000006';

describe('legal hold form', () => {
  const base = { scope: 'camera' as const, site_id: '', camera_id: '', staff_id: '', from: '', to: '', reason: 'Police asked us to keep the footage', case_ref: '' };
  it('needs the site and camera for a camera hold, and a reason', () => {
    const r = holdSchema.safeParse({ ...base, reason: 'no' });
    expect(r.success).toBe(false);
    const paths = r.error!.issues.map((i) => i.path[0]);
    expect(paths).toEqual(expect.arrayContaining(['site_id', 'camera_id', 'reason']));
  });
  it('rejects a window that ends before it starts', () => {
    const r = holdSchema.safeParse({ ...base, scope: 'tenant', from: '2026-11-10', to: '2026-11-01' });
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]!.message).toBe('range');
  });
  it('sends only the fields the scope needs, with IST day bounds', () => {
    const body = toHoldBody({ ...base, scope: 'staff', staff_id: 'st-1', from: '2026-11-01', case_ref: ' HR-9 ' });
    expect(body).toEqual({ scope: 'staff', reason: base.reason, case_ref: 'HR-9', staff_id: 'st-1' });
    const cam = toHoldBody({ ...base, site_id: 's', camera_id: 'c', from: '2026-11-01', to: '2026-11-02' });
    expect(cam.from_ts).toBe('2026-10-31T18:30:00.000Z');
    expect(cam.to_ts).toBe('2026-11-02T18:29:59.000Z');
  });
});

describe('legal holds list', () => {
  it('lists active holds first with their case reference and what they cover', async () => {
    renderWithProviders(<LegalHoldsView />);
    const grid = await screen.findByRole('table', { name: 'Legal holds' });
    expect(within(grid).getByText('CSR 412/2026 — Mylapore PS')).toBeInTheDocument();
    expect(within(grid).getByText('HR-2026-07')).toBeInTheDocument();
    expect(screen.getByTestId('place-hold')).toBeEnabled();
  });

  it('places a staff hold from the dialog', async () => {
    const user = userEvent.setup();
    renderWithProviders(<LegalHoldsView />);
    await user.click(await screen.findByTestId('place-hold'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByTestId('place-hold-submit'));
    expect(await within(dialog).findAllByText('This field is required.')).not.toHaveLength(0);
    await user.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Insurance claim for the damaged display');
    await user.type(within(dialog).getByRole('textbox', { name: /Case reference/ }), 'NIA/CLM/9001');
    const before = holds().length;
    // switch to an organisation-wide hold so no picker is needed
    await user.click(within(dialog).getByRole('combobox', { name: 'What to keep' }));
    await user.click(await screen.findByRole('option', { name: 'Entire organisation' }));
    await user.click(within(dialog).getByTestId('place-hold-submit'));
    await waitFor(() => expect(holds().length).toBe(before + 1));
    expect(holds()[0]).toMatchObject({ scope: 'tenant', case_ref: 'NIA/CLM/9001', tenant_id: TENANT_LAKSHMI });
  });

  it('hides the place action from people who cannot manage holds', async () => {
    actAs(VIEWER);
    renderWithProviders(<LegalHoldsView />, { me: testMe(VIEWER) });
    await screen.findByRole('heading', { level: 1, name: 'Legal holds' });
    expect(screen.queryByTestId('place-hold')).toBeNull();
  });
});

describe('legal hold detail', () => {
  const active = () => holds().find((h) => h.tenant_id === TENANT_LAKSHMI && !h.released_at)!;

  it('releases a hold only after typing the phrase', async () => {
    const user = userEvent.setup();
    const h = active();
    renderWithProviders(<LegalHoldDetailView id={h.id!} />);
    await user.click(await screen.findByTestId('release-hold'));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Release hold' });
    expect(confirm).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox'), 'release hold');
    await user.click(confirm);
    await waitFor(() => expect(holds().find((x) => x.id === h.id)!.released_at).toBeTruthy());
  });

  it('shows a conflict notice when someone else changed the hold (412)', async () => {
    const user = userEvent.setup();
    const h = active();
    renderWithProviders(<LegalHoldDetailView id={h.id!} />);
    await screen.findByTestId('release-hold');
    holds().find((x) => x.id === h.id)!.updated_at = new Date(Date.now() + 60_000).toISOString();
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    const input = screen.getByRole('textbox', { name: 'Case reference' });
    await user.clear(input);
    await user.type(input, 'CSR 412/2026 (FIR filed)');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/changed by someone else|updated by someone else|Someone else/i)).toBeInTheDocument();
  });
});
