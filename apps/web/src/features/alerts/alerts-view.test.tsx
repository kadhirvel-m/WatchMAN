import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, delay } from 'msw';
import { AlertsView } from './alerts-view';
import { renderWithProviders, testMe } from '@/test/render';
import { server, getTestDb } from '@/test/msw';

const VIEWER = '00000000-0000-4000-8009-000000000006';
const LAKSHMI = '00000000-0000-4000-8001-000000000001';

describe('Alerts inbox', () => {
  it('lists open alerts and acknowledges one optimistically', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AlertsView />);
    const rows = await screen.findAllByTestId('alert-row');
    expect(rows).toHaveLength(5);
    const first = rows[0]!;
    await user.click(within(first).getByRole('button', { name: /OK, seen/ }));
    await waitFor(() => expect(getTestDb().alerts.filter((a) => a.tenant_id === LAKSHMI && a.status === 'open')).toHaveLength(4));
    await waitFor(() => expect(screen.getAllByTestId('alert-row')).toHaveLength(4));
  });

  it('rolls back the optimistic update when the server rejects the ack', async () => {
    server.use(
      http.post('*/api/v1/alerts/:id/ack', async () => {
        await delay(50);
        return HttpResponse.json({ title: 'server', status: 503 }, { status: 503 });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<AlertsView />);
    const row = (await screen.findAllByTestId('alert-row'))[0]!;
    await user.click(within(row).getByRole('button', { name: /OK, seen/ }));
    // optimistic: badge flips to Acknowledged…
    expect(await within(row).findByText('Acknowledged')).toBeInTheDocument();
    // …then rolls back to Open after the 503
    await waitFor(() => expect(within(row).getByText('Open')).toBeInTheDocument());
  });

  it('filters by severity', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AlertsView />);
    await screen.findAllByTestId('alert-row');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Severity' }), 'critical');
    await waitFor(() => {
      const rows = screen.getAllByTestId('alert-row');
      expect(rows.every((r) => within(r).queryByText('Critical'))).toBe(true);
    });
  });

  it('hides acknowledge actions for users without alerts:ack', async () => {
    renderWithProviders(<AlertsView />, { me: testMe(VIEWER) });
    await screen.findAllByTestId('alert-row');
    expect(screen.queryByRole('button', { name: /OK, seen/ })).toBeNull();
  });

  it('renders in Tamil', async () => {
    renderWithProviders(<AlertsView />, { locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'எச்சரிக்கைகள்' })).toBeInTheDocument();
    expect((await screen.findAllByRole('button', { name: /சரி, பார்த்தேன்/ })).length).toBeGreaterThan(0);
  });
});
