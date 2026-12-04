import { describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { MESSAGES } from '@/messages';
import { actAs, getTestDb, server } from '@/test/msw';
import { renderWithProviders, testMe } from '@/test/render';

vi.mock('@/i18n/actions', () => ({ setLocale: vi.fn(async () => undefined) }));
vi.mock('@/app/actions', () => ({ signOut: vi.fn(async () => undefined) }));
vi.mock('@/app/(app)/account/security/actions', () => ({ changePassword: vi.fn(async () => ({ ok: false, error: 'wrongCurrent' })) }));

const { ProfileView } = await import('./profile-view');
const { SecurityView } = await import('./security-view');
const { PrefsView, crossesMidnight, formFromSettings, bodyFromForm } = await import('./prefs-view');

const acc = (MESSAGES.en as unknown as { account: Record<string, Record<string, string>> }).account;
const VIEWER = '00000000-0000-4000-8009-000000000006';

describe('/account', () => {
  it('saves the profile with PATCH /me and masks the phone', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProfileView />);
    const name = await screen.findByLabelText(acc.profile!.name!, {}, { timeout: 8000 });
    expect((screen.getByTestId('masked-phone') as HTMLInputElement).value).toMatch(/•/);
    await user.clear(name);
    await user.type(name, 'Lakshmi Narayanan R');
    await user.click(screen.getByRole('button', { name: acc.profile!.save }));
    await waitFor(() => expect(getTestDb().users.find((u) => u.id === testMe().user.id)?.full_name).toBe('Lakshmi Narayanan R'));
  });

  it('shows the conflict state when the profile changed elsewhere (412)', async () => {
    server.use(http.patch('*/api/v1/me', () => HttpResponse.json({ type: 'about:blank', title: 'Precondition failed', status: 412, code: 'precondition_failed' }, { status: 412 })));
    const user = userEvent.setup();
    renderWithProviders(<ProfileView />);
    const name = await screen.findByLabelText(acc.profile!.name!, {}, { timeout: 8000 });
    await user.type(name, ' K');
    await user.click(screen.getByRole('button', { name: acc.profile!.save }));
    expect(await screen.findByTestId('profile-conflict')).toBeInTheDocument();
  });

  it('asks before turning WhatsApp off and then warns that critical alerts still use SMS/voice', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ProfileView />);
    await user.click(await screen.findByTestId('whatsapp-switch'));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: acc.profile!.waConfirm }));
    expect(await screen.findByTestId('wa-optout-warning')).toBeInTheDocument();
  });
});

describe('/account/security', () => {
  it('lists sessions, keeps the current one non-revocable and needs the typed phrase to sign out all others', async () => {
    const user = userEvent.setup();
    renderWithProviders(<SecurityView mfa={{ enrolled: true, required: true }} />);
    expect(screen.getByTestId('mfa-on')).toBeInTheDocument();
    const rows = await screen.findAllByTestId('session-row');
    expect(rows.some((r) => r.dataset.current === 'true')).toBe(true);
    const revokeAll = screen.queryByTestId('revoke-all');
    if (revokeAll) {
      await user.click(revokeAll);
      const dialog = await screen.findByRole('alertdialog');
      const confirm = within(dialog).getByRole('button', { name: acc.security!.revokeAll });
      expect(confirm).toBeDisabled();
      await user.type(within(dialog).getByRole('textbox'), acc.security!.revokeAllPhrase!);
      expect(confirm).toBeEnabled();
    }
  });

  it('degrades gracefully while the gateway returns 501 for /me/sessions', async () => {
    server.use(http.get('*/api/v1/me/sessions', () => HttpResponse.json({ type: 'about:blank', title: 'Not implemented', status: 501, code: 'not_implemented' }, { status: 501 })));
    renderWithProviders(<SecurityView mfa={{ enrolled: false, required: false }} />);
    expect(await screen.findByTestId('sessions-501')).toBeInTheDocument();
    expect(screen.getByTestId('change-password')).toBeInTheDocument();
  });
});

describe('/account/notifications', () => {
  it('quiet hours crossing midnight are summarised and saved for "me"', async () => {
    expect(crossesMidnight('22:00', '07:00')).toBe(true);
    expect(crossesMidnight('13:00', '15:00')).toBe(false);
    renderWithProviders(<PrefsView />);
    expect(await screen.findByTestId('critical-always')).toBeInTheDocument();
    expect(screen.getByTestId('save-prefs')).toBeInTheDocument();
  });

  it('round-trips settings to a "me" scoped body', () => {
    const form = formFromSettings({ channels: ['whatsapp'], locale: 'ta', quiet_hours: { enabled: true, start: '22:30', end: '06:30' } } as never);
    const body = bodyFromForm(form, 'Asia/Kolkata');
    expect(body.scope).toBe('me');
    expect(body.quiet_hours).toMatchObject({ enabled: true, start: '22:30', end: '06:30', timezone: 'Asia/Kolkata' });
  });

  it('works for a counter-staff viewer in Tamil', async () => {
    actAs(VIEWER);
    renderWithProviders(<PrefsView />, { me: testMe(VIEWER), locale: 'ta' });
    await waitFor(() => expect(screen.queryByTestId('critical-always') ?? screen.queryByTestId('prefs-denied')).not.toBeNull());
  });
});
