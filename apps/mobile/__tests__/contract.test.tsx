import { screen, userEvent, waitFor } from '@testing-library/react-native';

import { ApiClient, type FetchLike } from '@/api/client';
import { createApi, emergencyStateFor } from '@/api/endpoints';
import { SITE_ID, SITE2_ID } from '@/api/mock/fixtures';
import { mockState } from '@/api/mock/mockFetch';
import { Alert, Camera, Me } from '@/api/types';
import { EmergencyScreen } from '@/screens/customer/MoreScreens';

import i18nEn from '@/i18n/locales/en.json';

import { renderWithProviders } from '../test/utils';

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

function apiWith(f: jest.Mock) {
  return createApi(
    new ApiClient({ baseUrl: 'https://api.watchman.test', hostAllowlist: ['api.watchman.test'], fetchImpl: f as unknown as FetchLike, getAccessToken: async () => 't', tenantId: () => 'tenant-9' }),
  );
}

describe('contract alignment (openapi.yaml + RESOLUTIONS v1.1)', () => {
  it('sends the active tenant as X-WM-Tenant-Id (R7)', async () => {
    const f = jest.fn(async () => ok({ items: [] }));
    await apiWith(f).listAlerts();
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>)['X-WM-Tenant-Id']).toBe('tenant-9');
  });

  it('maps ack actions to the per-action endpoints', async () => {
    const f = jest.fn(async () => ok({}));
    const api = apiWith(f);
    await api.ackAlert('a1', { action: 'false_alarm' });
    await api.ackAlert('a1', { action: 'real_incident' });
    await api.ackAlert('a1', { action: 'ack' });
    expect((f.mock.calls as unknown as [string][]).map((c) => c[0].replace('https://api.watchman.test/api/v1', ''))).toEqual([
      '/alerts/a1/false-alarm',
      '/alerts/a1/real-incident',
      '/alerts/a1/ack',
    ]);
  });

  it('posts panic to /emergency with the trigger_emergency body', async () => {
    const f = jest.fn(async () => ok({ id: 'em-1', action: 'panic' }));
    const p = await apiWith(f).triggerPanic(SITE_ID, 'idem-key-123');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/v1\/emergency$/);
    expect(JSON.parse(String(init.body))).toEqual({ action: 'panic', scope: 'site', site_id: SITE_ID, reason: 'SOS from WatchMAN mobile app', duration_minutes: 30 });
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('idem-key-123');
    expect(p.panic_id).toBe('em-1');
    expect(p.status).toBe('triggered');
  });

  it('registers push tokens at /push/subscriptions (R6 platform enum)', async () => {
    const f = jest.fn(async () => ok({}));
    await apiWith(f).registerPushToken({ token: 'ExponentPushToken[x]', provider: 'expo', platform: 'android', device_id: 'd', locale: 'ta', app_version: '1.0.0' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/push\/subscriptions$/);
    expect(JSON.parse(String(init.body))).toMatchObject({ platform: 'expo', token: 'ExponentPushToken[x]', locale: 'ta' });
  });

  it('normalises gateway DB-row shapes (id, acknowledged_at, plain-string jsonb)', () => {
    const a = Alert.parse({
      id: 'a1',
      tenant_id: 't',
      site_id: 's',
      rule_id: 'r',
      severity: 'high',
      status: 'acknowledged',
      title: 'Helmet at entry',
      body: { en: 'b', ta: 'த' },
      created_at: '2026-12-01T10:00:00.000Z',
      acknowledged_at: '2026-12-01T10:01:00.000Z',
    });
    expect(a.alert_id).toBe('a1');
    expect(a.acked_at).toBe('2026-12-01T10:01:00.000Z');
    expect(a.title).toEqual({ en: 'Helmet at entry' });
    const c = Camera.parse({ id: 'c1', site_id: 's', name: 'Gate', status: 'online', status_reason: null, analysis_enabled: null });
    expect(c.camera_id).toBe('c1');
    expect(c.analysed).toBe(true);
    const me = Me.parse({ id: 'u1', tenant_id: 't', display_name: 'X', roles: ['viewer', 'brand_new_role'], sites: [{ id: 's1', name: 'Shop' }] });
    expect(me.user_id).toBe('u1');
    expect(me.roles).toEqual(['viewer']);
    expect(me.sites[0]?.site_id).toBe('s1');
  });

  it('derives site emergency state from active emergencies (tenant-wide entries apply)', () => {
    const st = emergencyStateFor(SITE_ID, [
      { emergency_id: 'e1', action: 'mute', scope: 'tenant', site_id: null, until: '2026-12-01T12:00:00Z' },
      { emergency_id: 'e2', action: 'lockdown', scope: 'site', site_id: SITE2_ID, until: null },
      { emergency_id: 'e3', action: 'pause_analysis', scope: 'site', site_id: SITE_ID, until: null },
    ]);
    expect(st).toMatchObject({ muted: true, analysis_paused: true, lockdown: false, ids: { mute: 'e1', pause_analysis: 'e3' } });
  });
});

describe('Emergency controls screen', () => {
  it('requires a reason, starts an auto-expiring control and ends it via DELETE', async () => {
    const user = userEvent.setup();
    await renderWithProviders(<EmergencyScreen />);
    const card = await screen.findByTestId('emergency-mute');
    expect(card).toHaveTextContent(/OFF/);
    const muteBtn = screen.getByRole('button', { name: 'Mute alerts' });
    expect(muteBtn).toBeDisabled();
    await user.type(screen.getByLabelText('Reason (required)'), 'Festival rush');
    await user.press(muteBtn);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Unmute alerts' })).toBeOnTheScreen());
    const row = [...mockState.emergencies.values()][0]!;
    expect(row).toMatchObject({ action: 'mute', scope: 'site', site_id: SITE_ID });
    await user.press(screen.getByRole('button', { name: 'Unmute alerts' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Mute alerts' })).toBeOnTheScreen());
    expect(row.ended).toBe(true);
  });

  it('is not available for viewers', async () => {
    await renderWithProviders(<EmergencyScreen />, { role: 'viewer' });
    expect(await screen.findByText('Emergency controls are not available for your role')).toBeOnTheScreen();
  });

  it('emergency controls need emergency:trigger (owner by default); site managers are told why', async () => {
    await renderWithProviders(<EmergencyScreen />, { role: 'site_manager' });
    expect(await screen.findByText(i18nEn.emergency.notAllowed)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Mute alerts' })).toBeNull();
  });

  it('owners can mute', async () => {
    await renderWithProviders(<EmergencyScreen />, { role: 'tenant_owner' });
    await screen.findByTestId('emergency-lockdown');
    expect(screen.getByRole('button', { name: 'Mute alerts' })).toBeOnTheScreen();
  });
});
