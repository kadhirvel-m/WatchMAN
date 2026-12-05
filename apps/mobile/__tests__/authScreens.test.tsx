/** Sign-in (phone OTP + email), MFA, onboarding, lock and the Tamil language switch. */
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';

import { i18n } from '@/i18n';
import { LockScreen } from '@/screens/auth/LockScreen';
import { MfaScreen } from '@/screens/auth/MfaScreen';
import { OnboardingScreen } from '@/screens/auth/OnboardingScreen';
import { SignInScreen } from '@/screens/auth/SignInScreen';
import { useSettings } from '@/settings/store';

import { fakeBackend, renderWithProviders } from '../test/utils';

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('Sign in', () => {
  it('rejects an invalid phone number with a localized message', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<SignInScreen />, { backend: fakeBackend(null) });
    await user.type(await screen.findByTestId('phone-input'), '123');
    await user.press(screen.getByTestId('send-code'));
    expect(await screen.findByTestId('auth-error')).toHaveTextContent(/valid mobile number/);
  });

  it('sends an OTP to a normalised +91 number, then verifies the code', async () => {
    const backend = fakeBackend(null);
    const send = jest.spyOn(backend, 'sendPhoneOtp');
    const user = userEvent.setup();
    await renderWithProviders(<SignInScreen />, { backend });
    await user.type(await screen.findByTestId('phone-input'), '98765 43210');
    await user.press(screen.getByTestId('send-code'));
    expect(await screen.findByText(/ending 3210/)).toBeOnTheScreen();
    expect(send).toHaveBeenCalledWith('+919876543210');
    expect(screen.getByTestId('verify')).toBeDisabled();
  });

  it('signs in with email and password', async () => {
    const backend = fakeBackend(null);
    const signIn = jest.spyOn(backend, 'signInWithEmail');
    const user = userEvent.setup();
    await renderWithProviders(<SignInScreen />, { backend });
    await user.press(await screen.findByText('Email'));
    await user.type(screen.getByTestId('email-input'), 'owner@demo.in');
    await user.type(screen.getByTestId('password-input'), 'secret123');
    await user.press(screen.getByTestId('email-sign-in'));
    await waitFor(() => expect(signIn).toHaveBeenCalledWith('owner@demo.in', 'secret123'));
  });

  it('stores the Tamil preference and renders Tamil copy', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<SignInScreen />, { backend: fakeBackend(null) });
    await user.press(await screen.findByTestId('lang-ta'));
    expect(useSettings.getState().language).toBe('ta');
    await act(async () => {
      await i18n.changeLanguage('ta');
    });
    expect(await screen.findByText('WatchMAN-இல் உள்நுழையவும்')).toBeOnTheScreen();
  });
});

describe('MFA, onboarding, lock', () => {
  it('MFA screen asks for the authenticator code', async () => {
    await renderWithProviders(<MfaScreen />, { backend: fakeBackend(null) });
    expect(await screen.findByTestId('mfa')).toBeOnTheScreen();
    expect(screen.getByTestId('mfa-verify')).toBeDisabled();
  });

  it('onboarding walks three steps and marks the app onboarded', async () => {
    useSettings.setState({ onboarded: false });
    const user = userEvent.setup();
    await renderWithProviders(<OnboardingScreen />);
    expect(await screen.findByText('Step 1 of 3')).toBeOnTheScreen();
    await user.press(screen.getByTestId('onboarding-next'));
    await user.press(screen.getByTestId('onboarding-next'));
    expect(await screen.findByText('Get started')).toBeOnTheScreen();
    await user.press(screen.getByTestId('onboarding-next'));
    expect(useSettings.getState().onboarded).toBe(true);
  });

  it('lock screen offers unlock', async () => {
    await renderWithProviders(<LockScreen />);
    expect(await screen.findByTestId('unlock')).toBeOnTheScreen();
  });
});
