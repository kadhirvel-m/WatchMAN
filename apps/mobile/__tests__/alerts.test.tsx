import { act, screen, userEvent, waitFor } from '@testing-library/react-native';

import { buildApi } from '@/api';
import { ApiError } from '@/api/errors';
import { mockState, createMockFetch } from '@/api/mock/mockFetch';
import { SITE_ID, TENANT_ID } from '@/api/mock/fixtures';
import { AlertDetail } from '@/features/alerts/AlertDetail';
import { AlertsInbox } from '@/features/alerts/AlertsInbox';
import { useAlertsRealtime } from '@/features/alerts/hooks';
import { i18n } from '@/i18n';
import { mockRealtime } from '@/realtime/alertsRealtime';

import { renderWithProviders } from '../test/utils';

const CRITICAL_ID = '0193a001-0000-7000-8000-000000000001';

function InboxWithRealtime({ onOpen }: { onOpen: (id: string) => void }) {
  useAlertsRealtime(TENANT_ID);
  return <AlertsInbox onOpen={onOpen} />;
}

describe('Alerts inbox', () => {
  it('lists open alerts newest first with severity and opens the detail on press', async () => {
    const onOpen = jest.fn();
    const user = userEvent.setup();
    await renderWithProviders(<AlertsInbox onOpen={onOpen} />);

    const card = await screen.findByRole('button', { name: /Critical alert: Customer alone with open tray/ });
    expect(screen.getByText('Helmet worn at entry')).toBeOnTheScreen();
    // The acknowledged alert is hidden by the default "Open" filter.
    expect(screen.queryByText('Camera view blocked')).not.toBeOnTheScreen();

    await user.press(card);
    expect(onOpen).toHaveBeenCalledWith(CRITICAL_ID);
  });

  it('shows acknowledged alerts under the "All" filter', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<AlertsInbox onOpen={jest.fn()} />);
    await screen.findByText('Helmet worn at entry');
    await user.press(screen.getByTestId('filter-all'));
    expect(await screen.findByText('Camera view blocked')).toBeOnTheScreen();
  });

  it('refreshes from realtime when a new alert arrives', async () => {
    await renderWithProviders(<InboxWithRealtime onOpen={jest.fn()} />);
    await screen.findByText('Helmet worn at entry');
    expect(mockRealtime.size).toBe(1);

    mockState.alerts.push({
      ...mockState.alerts[0]!,
      alert_id: 'new-alert-1',
      title: { en: 'Fire or smoke detected', ta: 'தீ அல்லது புகை கண்டறியப்பட்டது' },
      created_at: new Date().toISOString(),
      site_id: SITE_ID,
    });
    await act(async () => mockRealtime.emit({ alertId: 'new-alert-1', kind: 'insert' }));
    expect(await screen.findByText('Fire or smoke detected')).toBeOnTheScreen();
  });

  it('renders Tamil titles when the language is Tamil', async () => {
    await renderWithProviders(<AlertsInbox onOpen={jest.fn()} />);
    await screen.findByText('Helmet worn at entry');
    await act(async () => {
      await i18n.changeLanguage('ta');
    });
    expect(await screen.findByText('நுழைவாயிலில் தலைக்கவசம் அணிந்தவர்')).toBeOnTheScreen();
    await act(async () => {
      await i18n.changeLanguage('en');
    });
  });

  it('shows an error with retry when the gateway fails, then recovers', async () => {
    const user = userEvent.setup();
    let fail = true;
    const real = buildApi(createMockFetch());
    await renderWithProviders(<AlertsInbox onOpen={jest.fn()} />, {
      api: {
        listAlerts: async (p) => {
          if (fail) throw new ApiError('server', 'down', { status: 503 });
          return real.listAlerts(p);
        },
      },
    });
    expect(await screen.findByText('WatchMAN is having a problem. We are on it — please try again shortly.')).toBeOnTheScreen();
    fail = false;
    await user.press(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Helmet worn at entry')).toBeOnTheScreen();
  });
});

describe('Alert detail snapshot (v1.2 signed snapshot URL)', () => {
  it('asks the gateway to sign the stored snapshot when the alert row only has its key', async () => {
    const calls: string[] = [];
    await renderWithProviders(<AlertDetail alertId="0193a001-0000-7000-8000-000000000003" />, {
      api: {
        alertSnapshotUrl: async (id: string) => {
          calls.push(id);
          return { url: 'https://media.watchman.test/snapshots/a3.jpg?sig=1', expires_at: new Date(Date.now() + 300_000).toISOString() };
        },
      },
    });
    expect(await screen.findByLabelText('Snapshot for Camera view blocked')).toBeOnTheScreen();
    expect(calls).toEqual(['0193a001-0000-7000-8000-000000000003']);
  });

  it('does not call the endpoint when the alert already carries a URL', async () => {
    const spy = jest.fn();
    await renderWithProviders(<AlertDetail alertId={CRITICAL_ID} />, { api: { alertSnapshotUrl: spy } });
    await screen.findByTestId('alert-status');
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('Alert detail ack actions', () => {
  it('acknowledges an alert optimistically and confirms with the server', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<AlertDetail alertId={CRITICAL_ID} />);
    expect(await screen.findByTestId('alert-status')).toHaveTextContent('Open');

    await user.press(screen.getByRole('button', { name: 'OK, seen it' }));

    await waitFor(() => expect(screen.getByTestId('alert-status')).toHaveTextContent('Acknowledged'));
    expect(mockState.alerts.find((a) => a.alert_id === CRITICAL_ID)?.status).toBe('acknowledged');
    // Once decided, the actions are disabled to prevent double submission.
    expect(screen.getByRole('button', { name: 'False alarm' })).toBeDisabled();
  });

  it('marks a false alarm', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<AlertDetail alertId={CRITICAL_ID} />);
    await screen.findByTestId('alert-status');
    await user.press(screen.getByRole('button', { name: 'False alarm' }));
    await waitFor(() => expect(mockState.alerts.find((a) => a.alert_id === CRITICAL_ID)?.status).toBe('false_alarm'));
  });

  it('rolls back the optimistic status and shows an error when the ack fails', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<AlertDetail alertId={CRITICAL_ID} />, {
      api: {
        ackAlert: async () => {
          throw new ApiError('forbidden', 'Forbidden', { status: 403 });
        },
      },
    });
    await screen.findByTestId('alert-status');
    await user.press(screen.getByRole('button', { name: 'Real incident' }));
    expect(await screen.findByText('Could not send your response. Please try again.')).toBeOnTheScreen();
    expect(screen.getByTestId('alert-status')).toHaveTextContent('Open');
  });

  it('is read-only for viewers (no ack buttons)', async () => {
    await renderWithProviders(<AlertDetail alertId={CRITICAL_ID} />, { role: 'viewer' });
    expect(await screen.findByText('You can view this alert but cannot respond to it.')).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'OK, seen it' })).not.toBeOnTheScreen();
  });

  it('renders the clip player and snapshot from allow-listed media hosts', async () => {
    await renderWithProviders(<AlertDetail alertId={CRITICAL_ID} />);
    expect(await screen.findByTestId('video-view')).toBeOnTheScreen();
    expect(screen.getByLabelText('Snapshot for Customer alone with open tray')).toBeOnTheScreen();
  });
});
