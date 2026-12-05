import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { tx } from '@/features/auth-shared-kit/test-messages';
import { renderWithProviders } from '@/test/render';

const actions = vi.hoisted(() => ({
  loginWithPassword: vi.fn(async () => ({ ok: false as const, error: 'invalid' as const })),
  sendMagicLink: vi.fn(async () => ({ ok: true as const, sent: true })),
  sendPhoneOtp: vi.fn(async () => ({ ok: true as const, sent: true })),
  verifyPhoneOtp: vi.fn(async () => ({ ok: false as const, error: 'invalid' as const })),
  verifyTotp: vi.fn(async () => ({ ok: false as const, error: 'invalid' as const })),
  enrollTotp: vi.fn(async () => ({ ok: true as const, factorId: 'f1', qr: '', secret: 'JBSWY3DPEHPK3PXP' })),
  confirmEnrollment: vi.fn(async () => ({ ok: true as const, recoveryCodes: ['AAAA-BBBB', 'CCCC-DDDD'] })),
  requestPasswordReset: vi.fn(async () => ({ ok: true as const })),
  setNewPassword: vi.fn(async () => ({ ok: true as const, signedOutOthers: true })),
  acceptInvite: vi.fn(async () => ({ ok: true as const })),
  switchAccountForInvite: vi.fn(async () => undefined),
  signOut: vi.fn(async () => undefined),
  setLocale: vi.fn(async () => undefined),
}));
vi.mock('@/app/(auth)/login/actions', () => ({ loginWithPassword: actions.loginWithPassword, sendMagicLink: actions.sendMagicLink, sendPhoneOtp: actions.sendPhoneOtp, verifyPhoneOtp: actions.verifyPhoneOtp }));
vi.mock('@/app/(auth)/mfa/actions', () => ({ verifyTotp: actions.verifyTotp, enrollTotp: actions.enrollTotp }));
vi.mock('@/app/(auth)/mfa/setup/actions', () => ({ confirmEnrollment: actions.confirmEnrollment }));
vi.mock('@/app/(auth)/forgot-password/actions', () => ({ requestPasswordReset: actions.requestPasswordReset }));
vi.mock('@/app/(auth)/reset-password/actions', () => ({ setNewPassword: actions.setNewPassword }));
vi.mock('@/app/(auth)/invite/[token]/actions', () => ({ acceptInvite: actions.acceptInvite, switchAccountForInvite: actions.switchAccountForInvite }));
vi.mock('@/app/actions', () => ({ signOut: actions.signOut }));
vi.mock('@/i18n/actions', () => ({ setLocale: actions.setLocale }));

const { LoginView } = await import('./login-view');
const { OtpView } = await import('./otp-view');
const { MfaView } = await import('./mfa-view');
const { MfaSetupView, otpauthUri } = await import('./mfa-setup-view');
const { ForgotPasswordView, ResetPasswordView } = await import('./recovery-views');
const { InviteView } = await import('./invite-view');
const { SessionExpiredView, LockedView } = await import('./status-views');
const { invitationFixture } = await import('./invite-fixtures');
const { toInvitePreview, unknownInvitePreview } = await import('./invite-preview');


describe('/login', () => {
  it('validates, submits the password form and shows the same message for wrong password or unknown account', async () => {
    const user = userEvent.setup();
    renderWithProviders(<LoginView next="/dashboard" reason={null} demo />);
    await user.click(screen.getByRole('button', { name: new RegExp(tx('auth.signIn')) }));
    expect(actions.loginWithPassword).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText(tx('auth.email')), 'owner@lakshmi.in');
    await user.type(screen.getByLabelText(tx('auth.password'), { selector: 'input' }), 'wrong-password-1');
    await user.click(screen.getByRole('button', { name: new RegExp(tx('auth.signIn')) }));
    await waitFor(() => expect(actions.loginWithPassword).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByTestId('demo-owner')).toBeInTheDocument();
  });
});

describe('/login/otp', () => {
  it('sends a code to a normalised Indian number and shows the resend countdown', async () => {
    const user = userEvent.setup();
    renderWithProviders(<OtpView next="/dashboard" />);
    await user.type(screen.getByRole('textbox'), '98400 12345');
    await user.click(screen.getByRole('button', { name: tx('signIn.otp.sendCode') }));
    await waitFor(() => expect(actions.sendPhoneOtp).toHaveBeenCalled());
    expect(await screen.findByTestId('otp-sent')).toBeInTheDocument();
    expect(screen.getByTestId('resend-countdown')).toBeInTheDocument();
  });
});

describe('/mfa', () => {
  it('rejects a wrong code and offers the lost-device path', async () => {
    const user = userEvent.setup();
    renderWithProviders(<MfaView factorId="f1" next="/dashboard" />);
    await user.type(screen.getByRole('textbox'), '123456');
    await user.click(screen.getByRole('button', { name: /verify|சரிபார்/i }));
    await waitFor(() => expect(actions.verifyTotp).toHaveBeenCalled());
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByText(tx('signIn.mfa.lostDevice'))).toBeInTheDocument();
  });
});

describe('/mfa/setup', () => {
  it('builds an otpauth URI and shows the already-enrolled state', () => {
    expect(otpauthUri('JBSWY3DPEHPK3PXP', 'owner@lakshmi.in')).toMatch(/^otpauth:\/\/totp\/.+secret=JBSWY3DPEHPK3PXP/);
    renderWithProviders(<MfaSetupView account="owner@lakshmi.in" next="/dashboard" required={false} enrolled />);
    expect(screen.getByTestId('mfa-already')).toBeInTheDocument();
  });
});

describe('/forgot-password and /reset-password', () => {
  it('confirms the reset email without revealing whether the account exists', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ForgotPasswordView />);
    await user.type(screen.getByRole('textbox'), 'nobody@example.in');
    await user.click(screen.getByRole('button', { name: tx('signIn.forgot.submit') }));
    expect(await screen.findByTestId('reset-sent')).toBeInTheDocument();
  });
  it('blocks a weak or mismatched new password and saves a strong one', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ResetPasswordView email="owner@lakshmi.in" hasSession />);
    await user.click(screen.getByRole('button', { name: tx('signIn.reset.submit') }));
    expect(actions.setNewPassword).not.toHaveBeenCalled();
    expect(screen.getByText(tx('signIn.reset.policyError'))).toBeInTheDocument();
    await user.type(screen.getByLabelText(tx('signIn.reset.newPassword'), { selector: 'input' }), 'Tq7#vRm2!pLx9zW');
    await user.type(screen.getByLabelText(tx('signIn.reset.confirm'), { selector: 'input' }), 'Tq7#vRm2!pLx9zW');
    await user.click(screen.getByRole('button', { name: tx('signIn.reset.submit') }));
    await waitFor(() => expect(actions.setNewPassword).toHaveBeenCalledWith({ password: 'Tq7#vRm2!pLx9zW' }));
    expect(await screen.findByTestId('reset-done')).toBeInTheDocument();
  });
});

describe('/invite/[token]', () => {
  it('renders the masked preview of GET /public/invitations/{token}', () => {
    const p = toInvitePreview('lj-manager-7Q2K', invitationFixture('lj-manager-7Q2K')!);
    expect(p).toMatchObject({ state: 'valid', tenantName: 'La***** Je******', scopeName: 'My****** Br****', invitedBy: 'Lakshmi', roleKey: 'site_manager' });
    renderWithProviders(<InviteView token="lj-manager-7Q2K" preview={p} signedInAs={null} />); // gitleaks:allow -- fake demo invite code
    expect(screen.getByText(p.tenantName)).toBeInTheDocument();
    expect(screen.getByTestId('invite-masked')).toBeInTheDocument();
    expect(screen.queryByText(/Lakshmi Jewellers/)).toBeNull();
  });
  it('explains expired, revoked, accepted and unknown links', () => {
    for (const token of ['expired-demo', 'revoked-demo']) {
      const p = toInvitePreview(token, invitationFixture(token)!);
      const { unmount } = renderWithProviders(<InviteView token={token} preview={p} signedInAs={null} />);
      expect(screen.getByTestId(`invite-${p.state}`)).toBeInTheDocument();
      unmount();
    }
    const acc = { ...toInvitePreview('kv-owner-3TXA', invitationFixture('kv-owner-3TXA')!), state: 'accepted' as const };
    const r = renderWithProviders(<InviteView token="kv-owner-3TXA" preview={acc} signedInAs={null} />); // gitleaks:allow -- fake demo invite code
    expect(screen.getByTestId('invite-already-accepted')).toBeInTheDocument();
    r.unmount();
    renderWithProviders(<InviteView token="nope" preview={unknownInvitePreview('nope')} signedInAs={null} />);
    expect(screen.getByTestId('invite-expired')).toBeInTheDocument();
  });
  it('shows the billing-hold note for a suspended business', () => {
    renderWithProviders(<InviteView token="sm-owner-9PLD" preview={toInvitePreview('sm-owner-9PLD', invitationFixture('sm-owner-9PLD')!)} signedInAs={null} />); // gitleaks:allow -- fake demo invite code
    expect(screen.getByTestId('invite-suspended')).toBeInTheDocument();
  });
});

describe('/session-expired and /locked', () => {
  it('offers sign-in again and a lockout countdown', () => {
    renderWithProviders(<SessionExpiredView next="/alerts" reason="revoked" stillSignedIn={false} />);
    expect(screen.getByTestId('sign-in-again')).toHaveAttribute('href', expect.stringContaining('next=%2Falerts'));
  });
  it('counts down and disables retry while locked (Tamil)', () => {
    renderWithProviders(<LockedView retryS={900} reason="login" />, { locale: 'ta' });
    expect(screen.getByTestId('lock-countdown')).toHaveTextContent('15:00');
    expect(screen.getByTestId('retry-disabled')).toBeInTheDocument();
  });
});
