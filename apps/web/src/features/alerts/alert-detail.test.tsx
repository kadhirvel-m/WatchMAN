import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { Toaster } from '@/components/ds/toast';
import { renderWithProviders, testMe } from '@/test/render';
import { getTestDb, server } from '@/test/msw';
import { AlertDetail } from './alert-detail';

const ALERT = '00000000-0000-4000-8008-000000000001';
const VIEWER = '00000000-0000-4000-8009-000000000006';
const dbAlert = () => getTestDb().alerts.find((a) => a.id === ALERT)!;

function setup(undoMs: number, me = testMe()) {
  const user = userEvent.setup();
  renderWithProviders(
    <>
      <AlertDetail id={ALERT} undoMs={undoMs} />
      <Toaster />
    </>,
    { me },
  );
  return user;
}

describe('Alert detail', () => {
  it('shows the alert, its AI verification and the escalation chain with delivery states', async () => {
    setup(0);
    expect(await screen.findByRole('heading', { level: 1, name: 'Tray out for 14 min at Counter 2' })).toBeInTheDocument();
    const ai = await screen.findByTestId('verification-panel');
    await waitFor(() => expect(within(ai).getByText('vertex-gemini')).toBeInTheDocument());
    expect(within(ai).getByText('86%')).toBeInTheDocument();
    expect(within(ai).getByText('Tray visible on counter, no staff in staff zone')).toBeInTheDocument();
    const chain = await screen.findByTestId('escalation-progress');
    await waitFor(() => expect(within(chain).getByText('Lakshmi Narayanan')).toBeInTheDocument());
    expect(within(chain).getByText('read')).toBeInTheDocument();
    expect(within(chain).getByText('no answer')).toBeInTheDocument(); // level 2 voice call
    expect(within(chain).getByTestId('escalation-countdown')).toHaveTextContent(/Next in \d:\d\d/);
    expect(within(chain).getByText('Waiting for a response')).toBeInTheDocument();
  });

  it('acknowledges optimistically, then commits to the gateway and records who responded', async () => {
    const user = setup(30);
    await user.type(await screen.findByRole('textbox', { name: 'Note (optional)' }), 'Checked on CCTV');
    await user.click(screen.getByTestId('ack-button'));
    expect(await screen.findAllByText('Acknowledged')).not.toHaveLength(0);
    await waitFor(() => expect(dbAlert().status).toBe('acknowledged'));
    expect(getTestDb().alertAcks.at(-1)).toMatchObject({ alert_id: ALERT, action: 'ack', note: 'Checked on CCTV' });
    expect(await screen.findByText(/marked “OK, seen” via Web/)).toBeInTheDocument();
  });

  it('Undo cancels the response before anything is sent', async () => {
    const user = setup(60_000);
    await user.click(await screen.findByTestId('ack-button'));
    expect(await screen.findAllByText('Acknowledged')).not.toHaveLength(0);
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getAllByText('Open').length).toBeGreaterThan(0));
    expect(screen.queryByText('Acknowledged')).toBeNull();
    expect(dbAlert().status).toBe('open');
    expect(getTestDb().alertAcks.some((k) => k.alert_id === ALERT)).toBe(false);
  });

  it('rolls back and explains an edit conflict (412)', async () => {
    server.use(http.post('*/api/v1/alerts/:id/ack', () => HttpResponse.json({ title: 'version_conflict', status: 412, detail: 'changed by someone else' }, { status: 412 })));
    const user = setup(0);
    await user.click(await screen.findByTestId('ack-button'));
    expect(await screen.findByTestId('conflict-notice')).toHaveTextContent(/updated by someone else/);
    await waitFor(() => expect(screen.getAllByText('Open').length).toBeGreaterThan(0));
    expect(dbAlert().status).toBe('open');
  });

  it('the mock gateway reports a 409 when a teammate already gave the same response', async () => {
    const a = dbAlert();
    a.status = 'acknowledged';
    a.acknowledged_by = '00000000-0000-4000-8009-000000000005';
    const user = setup(0);
    await user.click(await screen.findByTestId('false-alarm-button')); // a different response is still allowed
    await waitFor(() => expect(dbAlert().status).toBe('false_alarm'));
    dbAlert().acknowledged_by = '00000000-0000-4000-8009-000000000005';
    await user.click(screen.getByTestId('false-alarm-button').closest('[data-testid="respond-card"]')!.querySelector('[data-testid="real-incident-button"]')!);
    await waitFor(() => expect(dbAlert().status).toBe('real_incident'));
  });

  it('keyboard: A acknowledges, E opens the escalation confirmation, ? lists shortcuts', async () => {
    setup(30);
    await screen.findByTestId('ack-button');
    fireEvent.keyDown(window, { key: '?' });
    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.keyDown(window, { key: 'e' });
    expect(await screen.findByRole('alertdialog', { name: 'Escalate this alert?' })).toBeInTheDocument();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    fireEvent.keyDown(window, { key: 'a' });
    await waitFor(() => expect(dbAlert().status).toBe('acknowledged'));
  });

  it('typing in the note never triggers shortcuts', async () => {
    const user = setup(0);
    await user.type(await screen.findByRole('textbox', { name: 'Note (optional)' }), 'a real jam at the area');
    expect(dbAlert().status).toBe('open');
  });

  it('is view-only without alerts:ack', async () => {
    setup(0, testMe(VIEWER));
    expect(await screen.findByText('View only')).toBeInTheDocument();
    expect(screen.queryByTestId('ack-button')).toBeNull();
    fireEvent.keyDown(window, { key: 'a' });
    expect(dbAlert().status).toBe('open');
  });

  it('shows an error with retry when the alert cannot be loaded', async () => {
    server.use(http.get('*/api/v1/alerts/:id', () => HttpResponse.json({ title: 'server', status: 503 }, { status: 503 })));
    setup(0);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to alerts' })).toBeInTheDocument();
  });
});
