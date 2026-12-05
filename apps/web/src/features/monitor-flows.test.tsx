/** Monitor area write flows against the mock gateway (contract-validated by the test setup). */
import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders, testMe } from '@/test/render';
import { actAs } from '@/test/msw';
import { BillingExceptionDetail } from '@/features/billing-exceptions/billing-exception-detail';
import { ReportsView } from '@/features/reports/reports-view';
import { ReportDetail } from '@/features/reports/report-detail';
import { WatchlistView } from '@/features/watchlist/watchlist-view';

const VIEWER = '00000000-0000-4000-8009-000000000006';

async function api<T>(path: string): Promise<T> {
  return (await fetch(`/api/v1${path}`)).json() as Promise<T>;
}

describe('monitor write flows', () => {
  it('flags a billing exception with a note and records it on the server', async () => {
    const user = userEvent.setup();
    const list = await api<{ items: { id: string; status: string }[] }>('/billing-exceptions');
    const ex = list.items.find((x) => x.status === 'new') ?? list.items[0]!;
    renderWithProviders(<BillingExceptionDetail id={ex.id} />);
    await user.click(await screen.findByRole('radio', { name: 'Needs follow-up' }));
    const note = screen.getByRole('textbox');
    await user.type(note, 'Discount given without approval');
    await user.click(screen.getByTestId('save-review'));
    await waitFor(async () => expect((await api<{ status: string }>(`/billing-exceptions/${ex.id}`)).status).toBe('flagged'));
  });

  it('creates a PDF report from the reports hub', async () => {
    const user = userEvent.setup();
    const before = (await api<{ items: unknown[] }>('/reports?limit=100')).items.length;
    renderWithProviders(<ReportsView />);
    await screen.findByTestId('summary-text');
    await user.click(screen.getByTestId('report-generate'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Create PDF report' }));
    await waitFor(async () => expect((await api<{ items: unknown[] }>('/reports?limit=100')).items.length).toBe(before + 1));
  });

  it('refuses report kinds that do not apply to the business', async () => {
    renderWithProviders(<ReportDetail kind="logistics" />);
    expect(await screen.findByRole('heading', { level: 1, name: 'This report is not available' })).toBeInTheDocument();
  });

  it('opens the weekly digest in Tamil', async () => {
    renderWithProviders(<ReportDetail kind="digest" />, { locale: 'ta' });
    expect(await screen.findByRole('heading', { level: 1, name: 'வாராந்திரச் சுருக்கம்' })).toBeInTheDocument();
    expect(await screen.findByTestId('digest-text')).toBeInTheDocument();
  });

  it('keeps watchlist changes away from read-only viewers', async () => {
    actAs(VIEWER);
    renderWithProviders(<WatchlistView />, { me: testMe(VIEWER) });
    expect(await screen.findByTestId('watch-add')).toBeDisabled();
  });
});
