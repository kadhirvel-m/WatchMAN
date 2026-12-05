import { act, fireEvent, render, screen, userEvent, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Linking } from 'react-native';

import { ApiError } from '@/api/errors';
import { mockState } from '@/api/mock/mockFetch';
import { HoldToConfirmButton } from '@/components/HoldToConfirmButton';
import { SosScreen as PanicScreen } from '@/screens/customer/SosScreens';

import { renderWithProviders } from '../test/utils';

function renderButton(onConfirm: jest.Mock, holdMs = 3000) {
  return render(
    <HoldToConfirmButton
      testID="hold"
      label="HOLD FOR SOS"
      holdingLabel={(s) => `Keep holding… ${s}`}
      hint="hint"
      a11yArmedAnnouncement="armed"
      holdMs={holdMs}
      onConfirm={onConfirm}
    />,
  );
}

describe('HoldToConfirmButton', () => {
  beforeEach(() => jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] }));
  afterEach(() => jest.useRealTimers());

  it('does not fire when released before the hold time and shows a countdown while holding', async () => {
    const onConfirm = jest.fn();
    await renderButton(onConfirm);
    const btn = screen.getByTestId('hold');

    await fireEvent(btn, 'pressIn');
    await act(async () => {
      jest.advanceTimersByTime(1100);
    });
    expect(screen.getByText('Keep holding… 2')).toBeOnTheScreen();
    await fireEvent(btn, 'pressOut');
    await act(async () => {
      jest.advanceTimersByTime(5000);
    });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText('HOLD FOR SOS')).toBeOnTheScreen();
  });

  it('fires exactly once after a full hold', async () => {
    const onConfirm = jest.fn();
    await renderButton(onConfirm);
    const btn = screen.getByTestId('hold');
    await fireEvent(btn, 'pressIn');
    await act(async () => {
      jest.advanceTimersByTime(3200);
    });
    await fireEvent(btn, 'pressOut');
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('supports screen readers with a two-step activate confirmation', async () => {
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const onConfirm = jest.fn();
    await renderButton(onConfirm);
    const btn = screen.getByRole('button', { name: 'HOLD FOR SOS' });
    await fireEvent(btn, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(announce).toHaveBeenCalledWith('armed');
    await fireEvent(btn, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    announce.mockRestore();
  });

  it('requires re-arming after the screen-reader confirmation window expires', async () => {
    jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => undefined);
    const onConfirm = jest.fn();
    await renderButton(onConfirm);
    const btn = screen.getByRole('button', { name: 'HOLD FOR SOS' });
    await fireEvent(btn, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    jest.setSystemTime(Date.now() + 7000);
    await fireEvent(btn, 'accessibilityAction', { nativeEvent: { actionName: 'activate' } });
    expect(onConfirm).not.toHaveBeenCalled();
  });
});

describe('PanicScreen', () => {
  it('sends the panic after hold-to-confirm and shows who is being called', async () => {
    await renderWithProviders(<PanicScreen holdMs={200} />);
    const hold = await screen.findByTestId('panic-hold');
    await waitFor(() => expect(hold).toBeEnabled());
    await fireEvent(hold, 'pressIn');

    expect(await screen.findByTestId('panic-active', {}, { timeout: 3000 })).toBeOnTheScreen();
    // The contact list renders once the emergency response arrives, which can lag the active view on slow runners.
    expect((await screen.findAllByText('Calling your contacts…', {}, { timeout: 3000 })).length).toBeGreaterThan(0);
    expect(await screen.findByText('Owner (Lakshmi)', {}, { timeout: 3000 })).toBeOnTheScreen();
    expect(screen.getByText('Manager (Senthil)')).toBeOnTheScreen();
    expect(await screen.findByText('Saving clips from 8 cameras', {}, { timeout: 3000 })).toBeOnTheScreen();
    expect([...mockState.emergencies.values()].filter((e) => e.action === 'panic')).toHaveLength(1);
  });

  it('lets the user cancel once safe', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<PanicScreen holdMs={100} />);
    const hold = await screen.findByTestId('panic-hold');
    await waitFor(() => expect(hold).toBeEnabled());
    await fireEvent(hold, 'pressIn');
    await screen.findByTestId('panic-active', {}, { timeout: 3000 });
    await user.press(screen.getByTestId('panic-cancel'));
    expect((await screen.findAllByText('SOS cancelled')).length).toBeGreaterThan(0);
  });

  it('falls back to calling 112 when the SOS cannot be delivered', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const user = userEvent.setup();
    await renderWithProviders(<PanicScreen holdMs={100} />, {
      api: {
        triggerPanic: async () => {
          throw new ApiError('network', 'offline');
        },
      },
    });
    const hold = await screen.findByTestId('panic-hold');
    await waitFor(() => expect(hold).toBeEnabled());
    await fireEvent(hold, 'pressIn');
    expect(await screen.findByText('SOS could not be sent. Try again, or call 112 now.', {}, { timeout: 3000 })).toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Call 112 (police / emergency)' }));
    expect(open).toHaveBeenCalledWith('tel:112');
    open.mockRestore();
  });

  it('reuses the same Idempotency-Key when the user retries a failed SOS', async () => {
    const keys: string[] = [];
    const user = userEvent.setup();
    let calls = 0;
    await renderWithProviders(<PanicScreen holdMs={100} />, {
      api: {
        triggerPanic: async (_site, key) => {
          keys.push(key);
          calls++;
          throw new ApiError('timeout', 'timeout');
        },
      },
    });
    const hold = await screen.findByTestId('panic-hold');
    await waitFor(() => expect(hold).toBeEnabled());
    await fireEvent(hold, 'pressIn');
    await screen.findByText('SOS could not be sent. Try again, or call 112 now.', {}, { timeout: 3000 });
    await user.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(calls).toBe(2));
    expect(keys[0]).toBe(keys[1]);
  });
});
