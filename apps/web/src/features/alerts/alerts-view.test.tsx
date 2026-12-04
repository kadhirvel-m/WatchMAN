import { describe, expect, it } from 'vitest';
import { screen, waitFor, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, delay } from 'msw';
import { AlertsView } from './alerts-view';
import { renderWithProviders, testMe } from '@/test/render';
import { server, getTestDb } from '@/test/msw';

const VIEWER = '00000000-0000-4000-8009-000000000006';
const LAKSHMI = '00000000-0000-4000-8001-000000000001';
const openCount = () => getTestDb().alerts.filter((a) => a.tenant_id === LAKSHMI && a.status === 'open').length;

describe('Alert inbox & triage', () => {
  it('lists open alerts, previews the first and acknowledges one with undo window', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AlertsView undoMs={10} />);
    const rows = await screen.findAllByTestId('alert-row');
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveAttribute('aria-current', 'true');
    expect(await screen.findByTestId('alert-preview')).toBeInTheDocument();
    await user.click(within(rows[0]!).getByRole('button', { name: /OK, seen/ }));
    // optimistic: the row leaves the open inbox at once…
    await waitFor(() => expect(screen.getAllByTestId('alert-row')).toHaveLength(4));
    // …and the response reaches the server when the undo window closes
    await waitFor(() => expect(openCount()).toBe(4));
  });

  it('rolls back when the server rejects the acknowledgement', async () => {
    server.use(
      http.post('*/api/v1/alerts/:id/ack', async () => {
        // long enough that the optimistic state (4 rows) outlives waitFor's 50 ms polling even on a loaded machine
        await delay(400);
        return HttpResponse.json({ title: 'server', status: 503 }, { status: 503 });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<AlertsView undoMs={10} />);
    const row = (await screen.findAllByTestId('alert-row'))[0]!;
    await user.click(within(row).getByRole('button', { name: /OK, seen/ }));
    await waitFor(() => expect(screen.getAllByTestId('alert-row')).toHaveLength(4));
    await waitFor(() => expect(screen.getAllByTestId('alert-row')).toHaveLength(5));
    expect(openCount()).toBe(5);
  });

  it('triages from the keyboard: j moves the selection, f marks a false alarm', async () => {
    renderWithProviders(<AlertsView undoMs={10} />);
    const rows = await screen.findAllByTestId('alert-row');
    fireEvent.keyDown(window, { key: 'j' });
    await waitFor(() => expect(rows[1]).toHaveAttribute('aria-current', 'true'));
    fireEvent.keyDown(window, { key: 'f' });
    await waitFor(() => expect(screen.getAllByTestId('alert-row')).toHaveLength(4));
    await waitFor(() => expect(getTestDb().alerts.filter((a) => a.tenant_id === LAKSHMI && a.status === 'false_alarm').length).toBeGreaterThan(0));
  });

  it('bulk-acknowledges the selected alerts with a single undo', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AlertsView undoMs={10} />);
    const rows = await screen.findAllByTestId('alert-row');
    await user.click(within(rows[0]!).getByRole('checkbox'));
    await user.click(within(rows[1]!).getByRole('checkbox'));
    const bar = await screen.findByTestId('bulk-bar');
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: /OK, seen/ }));
    await waitFor(() => expect(screen.getAllByTestId('alert-row')).toHaveLength(3));
    await waitFor(() => expect(openCount()).toBe(3));
  });

  it('hides respond actions for a viewer without alerts:ack', async () => {
    renderWithProviders(<AlertsView />, { me: testMe(VIEWER) });
    await screen.findAllByTestId('alert-row');
    expect(screen.queryByRole('button', { name: /OK, seen/ })).toBeNull();
  });

  it('shows an error with retry', async () => {
    server.use(http.get('*/api/v1/alerts', () => HttpResponse.json({ title: 'boom', status: 500 }, { status: 500 })));
    renderWithProviders(<AlertsView />);
    expect(await screen.findByRole('button', { name: /Retry/ }, { timeout: 8000 })).toBeInTheDocument();
  });

  it('switches to the threads view (BL-06)', async () => {
    const user = userEvent.setup();
    renderWithProviders(<AlertsView />);
    await screen.findAllByTestId('alert-row');
    await user.click(screen.getByRole('radio', { name: 'Threads' }));
    expect(await screen.findByTestId('threads-panel')).toBeInTheDocument();
  });

  it('renders in Tamil', async () => {
    renderWithProviders(<AlertsView />, { locale: 'ta' });
    expect(await screen.findByRole('heading', { name: 'எச்சரிக்கைகள்' })).toBeInTheDocument();
    expect((await screen.findAllByRole('button', { name: /சரி, பார்த்தேன்/ })).length).toBeGreaterThan(0);
  });
});
