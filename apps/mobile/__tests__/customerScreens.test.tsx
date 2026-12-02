import { fireEvent, screen, userEvent, waitFor } from '@testing-library/react-native';

import { AssistantChat } from '@/features/assistant/AssistantChat';
import { LoginScreen } from '@/features/auth/LoginScreen';
import { CameraList } from '@/features/cameras/CameraList';
import { SettingsScreen } from '@/features/settings/SettingsScreen';
import { i18n } from '@/i18n';

import { fakeBackend, renderWithProviders } from '../test/utils';

describe('Assistant chat', () => {
  it('sends a question and renders the answer with image and clip parts', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<AssistantChat />);
    await user.type(screen.getByLabelText('Message to WatchMAN assistant'), 'Show today alerts');
    await user.press(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Today there are 2 open alerts/)).toBeOnTheScreen();
    expect(screen.getByLabelText('Counter 2 overhead')).toBeOnTheScreen();
    expect(screen.getByTestId('video-view')).toBeOnTheScreen();
  });

  it('records and sends a voice note', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<AssistantChat />);
    await user.press(await screen.findByRole('button', { name: 'Voice' }));
    await user.press(await screen.findByRole('button', { name: /Stop and send/ }));
    expect(await screen.findByText('Voice note (3 s)')).toBeOnTheScreen();
    expect(await screen.findByText(/voice note/)).toBeOnTheScreen();
  });
});

describe('Login (mock Supabase backend)', () => {
  it('rejects an invalid phone number with a localized message', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<LoginScreen />, { backend: fakeBackend(null) });
    await user.type(screen.getByLabelText('Mobile number'), '123');
    await user.press(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText(/Enter a valid mobile number/)).toBeOnTheScreen();
  });

  it('sends an OTP to a normalised +91 number and asks for the code', async () => {
    const backend = fakeBackend(null);
    const send = jest.spyOn(backend, 'sendPhoneOtp');
    const user = userEvent.setup();
    await renderWithProviders(<LoginScreen />, { backend });
    await user.type(screen.getByLabelText('Mobile number'), '98765 43210');
    await user.press(screen.getByRole('button', { name: 'Send code' }));
    expect(await screen.findByText(/number ending 3210/)).toBeOnTheScreen();
    expect(send).toHaveBeenCalledWith('+919876543210');
  });
});

describe('Cameras', () => {
  it('lists cameras with status labels (not colour-only)', async () => {
    await renderWithProviders(<CameraList active={false} />);
    expect(await screen.findByText('Counter 2 overhead')).toBeOnTheScreen();
    expect(screen.getByText('2 of 5 cameras online')).toBeOnTheScreen();
    expect(screen.getAllByText('Tampered').length).toBeGreaterThan(0);
    expect(screen.getByText('The camera view looks covered or blocked')).toBeOnTheScreen();
  });
});

describe('Settings', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('switches the app language to Tamil', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<SettingsScreen showNotificationPrefs={false} />);
    await user.press(await screen.findByTestId('lang-ta'));
    await waitFor(() => expect(screen.getByText('மொழி')).toBeOnTheScreen());
  });

  it('validates quiet hours and saves notification settings', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<SettingsScreen />);
    await fireEvent(await screen.findByRole('switch', { name: 'Quiet hours' }), 'valueChange', true);
    const start = await screen.findByLabelText('Start (HH:MM)');
    await user.clear(start);
    await user.type(start, '25:00');
    expect(screen.getByText(/Enter times as HH:MM/)).toBeOnTheScreen();
    await user.clear(start);
    await user.type(start, '22:30');
    await user.press(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Saved')).toBeOnTheScreen();
  });
});
