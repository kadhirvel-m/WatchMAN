import { screen } from '@testing-library/react-native';

import Index from '../app/index';
import { hasPermission, selectMode } from '@/auth/roles';
import { useSettings } from '@/settings/store';

import { fakeBackend, renderWithProviders } from '../test/utils';

jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text: RNText } = require('react-native');
  return { Redirect: ({ href }: { href: string }) => <RNText testID="redirect">{href}</RNText> };
});

describe('role-based mode selection', () => {
  it.each([
    [['tenant_owner'], 'customer'],
    [['tenant_admin'], 'customer'],
    [['site_manager'], 'customer'],
    [['viewer'], 'customer'],
    [['technician'], 'technician'],
  ] as const)('%j → %s', (roles, mode) => {
    const sel = selectMode(roles);
    expect(sel.kind === 'mode' && sel.mode).toBe(mode);
  });

  it('defaults dual-role users to customer mode but honours an explicit preference', () => {
    expect(selectMode(['technician', 'site_manager'])).toEqual({ kind: 'mode', mode: 'customer', available: ['customer', 'technician'] });
    expect(selectMode(['technician', 'site_manager'], 'technician')).toMatchObject({ mode: 'technician' });
    // A preference for a mode the user cannot use is ignored.
    expect(selectMode(['viewer'], 'technician')).toMatchObject({ mode: 'customer' });
  });

  it('sends roles without a mobile mode to the web panel', () => {
    expect(selectMode(['super_admin'])).toEqual({ kind: 'unsupported', reason: 'no_app_role' });
    expect(selectMode(['dealer_admin', 'auditor'])).toEqual({ kind: 'unsupported', reason: 'no_app_role' });
    expect(selectMode([])).toEqual({ kind: 'unsupported', reason: 'no_app_role' });
  });

  it('uses server permissions when present, role defaults otherwise', () => {
    expect(hasPermission({ roles: ['viewer'], permissions: [] }, 'alert:ack')).toBe(true);
    expect(hasPermission({ roles: ['viewer'], permissions: [] }, 'emergency:trigger')).toBe(false);
    expect(hasPermission({ roles: ['viewer'], permissions: [] }, 'schedule:write')).toBe(false);
    expect(hasPermission({ roles: ['tenant_owner'], permissions: [] }, 'emergency:trigger')).toBe(true);
    expect(hasPermission({ roles: ['site_manager'], permissions: [] }, 'emergency:trigger')).toBe(false);
    // Server-granted permissions are authoritative even for a "lower" role.
    expect(hasPermission({ roles: ['viewer'], permissions: ['emergency:trigger'] }, 'emergency:trigger')).toBe(true);
    expect(hasPermission({ roles: ['tenant_owner'], permissions: ['alert:read'] }, 'alert:ack')).toBe(false);
    expect(hasPermission(null, 'alert:ack')).toBe(false);
  });

  it.each([
    ['tenant_owner', '/home'],
    ['viewer', '/home'],
    ['technician', '/jobs'],
    ['super_admin', '/unsupported'],
  ] as const)('entry route sends %s to %s', async (role, href) => {
    useSettings.setState({ onboarded: true });
    await renderWithProviders(<Index />, { role });
    expect(await screen.findByTestId('redirect')).toHaveTextContent(href);
  });

  it('sends a first-time customer to onboarding', async () => {
    useSettings.setState({ onboarded: false });
    await renderWithProviders(<Index />, { role: 'tenant_owner' });
    expect(await screen.findByTestId('redirect')).toHaveTextContent('/onboarding');
  });

  it('sends signed-out users to sign-in', async () => {
    await renderWithProviders(<Index />, { backend: fakeBackend(null) });
    expect(await screen.findByTestId('redirect')).toHaveTextContent('/sign-in');
  });
});
