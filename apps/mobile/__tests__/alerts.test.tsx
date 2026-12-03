/**
 * Alert inbox and detail: one-tap responses with a 5 s undo, swipe / screen-reader actions,
 * clip player, escalation chain, AI verification, snooze, read-only and offline behaviour.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, userEvent, waitFor, within } from '@testing-library/react-native';

import { mockState } from '@/api/mock/mockFetch';
import { useScenario } from '@/demo/scenario';
import { __setOutboxForTests, getOutbox } from '@/offline/outboxRuntime';
import { AlertDetailScreen } from '@/screens/customer/AlertDetailScreen';
import { AlertsScreen } from '@/screens/customer/AlertsScreen';

import { renderWithProviders, setRouteParams } from '../test/utils';

beforeEach(async () => {
  await AsyncStorage.clear();
  __setOutboxForTests(null);
});
afterEach(() => {
  useScenario.getState().reset();
  onlineManager.setOnline(true);
});

const firstOpen = () => mockState.alerts.find((a) => a.status === 'open' && a.tenant_id === mockState.alerts[0]!.tenant_id)!;

describe('Alert inbox', () => {
  it('lists open alerts with severity filters and a swipe hint', async () => {
    await renderWithProviders(<AlertsScreen />);
    expect(await screen.findByTestId('filter-open')).toBeOnTheScreen();
    expect(await screen.findByText('Swipe right for OK seen, left for more')).toBeOnTheScreen();
    expect(screen.getByTestId('sev-critical')).toBeOnTheScreen();
  });

  it('responds through the screen-reader action and can be undone within 5 s', async () => {
    await renderWithProviders(<AlertsScreen />);
    const target = firstOpen();
    const row = await screen.findByTestId(`alert-${target.alert_id}`);
    const btn = within(row).getAllByRole('button')[0]!;
    await fireEvent(btn, 'accessibilityAction', { nativeEvent: { actionName: 'false_alarm' } });
    expect(await screen.findByText(/Marked as false alarm/)).toBeOnTheScreen();
    await waitFor(() => expect(getOutbox().snapshot()).toHaveLength(1));
    expect(getOutbox().snapshot()[0]!.action).toMatchObject({ type: 'alert.ack', alertId: target.alert_id, action: 'false_alarm' });
    await fireEvent.press(screen.getByText('Undo'));
    expect(await screen.findByText('Undone')).toBeOnTheScreen();
    expect(getOutbox().snapshot()).toHaveLength(0);
  });

  it('long-press opens the response sheet', async () => {
    await renderWithProviders(<AlertsScreen />);
    const target = firstOpen();
    const row = await screen.findByTestId(`alert-${target.alert_id}`);
    await fireEvent(within(row).getAllByRole('button')[0]!, 'longPress');
    expect(await screen.findByTestId('sheet-escalate')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('sheet-escalate'));
    expect(await screen.findByText(/Escalated to the next contact/)).toBeOnTheScreen();
  });

  it('queues the response while offline and says so', async () => {
    await renderWithProviders(<AlertsScreen />);
    const target = firstOpen();
    const row = await screen.findByTestId(`alert-${target.alert_id}`);
    await act(async () => {
      onlineManager.setOnline(false);
    });
    await fireEvent(within(row).getAllByRole('button')[0]!, 'accessibilityAction', { nativeEvent: { actionName: 'ack' } });
    expect(await screen.findByText(/Will send when online/)).toBeOnTheScreen();
    expect(await screen.findByTestId('banner-offline')).toBeOnTheScreen();
  });
});

describe('Alert detail', () => {
  it('shows the clip player, escalation chain and AI verification', async () => {
    const a = firstOpen();
    setRouteParams({ id: a.alert_id });
    await renderWithProviders(<AlertDetailScreen />);
    expect(await screen.findByTestId('clip-player')).toBeOnTheScreen();
    expect(screen.getByText('Demo footage')).toBeOnTheScreen();
    expect(await screen.findByTestId('escalation-chain')).toBeOnTheScreen();
    expect(screen.getByTestId('verification-card')).toBeOnTheScreen();
    expect(screen.getByTestId('action-ack')).toBeEnabled();
  });

  it('snoozes similar alerts through the outbox', async () => {
    const user = userEvent.setup();
    const a = firstOpen();
    setRouteParams({ id: a.alert_id });
    const before = mockState.snoozes.length;
    await renderWithProviders(<AlertDetailScreen />);
    await user.press(await screen.findByTestId('snooze-open'));
    expect(await screen.findByText('Critical alerts are always delivered, even while snoozed.')).toBeOnTheScreen();
    await user.press(screen.getByTestId('snooze-confirm'));
    await waitFor(() => expect(mockState.snoozes.length).toBe(before + 1));
  });

  it('is view-only while the account is on hold (non-payment)', async () => {
    useScenario.getState().apply({ readOnly: true });
    const a = firstOpen();
    setRouteParams({ id: a.alert_id });
    await renderWithProviders(<AlertDetailScreen />);
    expect(await screen.findByTestId('banner-readonly')).toBeOnTheScreen();
    await waitFor(() => expect(screen.getByTestId('action-ack')).toBeDisabled());
  });
});
