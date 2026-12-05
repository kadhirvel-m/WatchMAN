import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react-native';
import type { ReactElement, ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';

import { __setApiForTests, buildApi, type Api } from '@/api';
import { mockTokenForRole, resetMockState } from '@/api/mock/mockFetch';
import type { Role } from '@/api/types';
import { AuthProvider } from '@/auth/AuthProvider';
import type { AuthBackend } from '@/auth/backend';
import { i18n, initI18n } from '@/i18n';
import { ToastProvider } from '@/ds/Toast';
import { ThemeProvider } from '@/ds/theme';

/** A signed-in fake auth backend for a given role (talks to the in-process mock gateway). */
export function fakeBackend(role: Role | null): AuthBackend {
  let token: string | null = role ? mockTokenForRole(role) : null;
  return {
    hasSession: async () => token !== null,
    getAccessToken: async () => token,
    refresh: async () => token !== null,
    sendPhoneOtp: async () => undefined,
    verifyPhoneOtp: async () => {
      token = mockTokenForRole('tenant_owner');
    },
    signInWithEmail: async () => {
      token = mockTokenForRole('tenant_owner');
    },
    mfaRequired: async () => false,
    verifyMfa: async () => undefined,
    signOut: async () => {
      token = null;
    },
    onSignedOut: () => () => undefined,
  };
}

export function newTestQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false, gcTime: Infinity } } });
}

export function Providers({ children, role = 'tenant_owner', client, backend }: { children: ReactNode; role?: Role | null; client?: QueryClient; backend?: AuthBackend }) {
  initI18n('en');
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client ?? newTestQueryClient()}>
        <ThemeProvider forceScheme="dark">
          <ToastProvider>
            <AuthProvider backend={backend ?? fakeBackend(role)}>{children}</AuthProvider>
          </ToastProvider>
        </ThemeProvider>
      </QueryClientProvider>
    </I18nextProvider>
  );
}

/** The real client wired to the in-process mock gateway, with optional endpoint overrides. */
export function mockApi(overrides: Partial<Api> = {}): Api {
  return { ...buildApi(), ...overrides };
}

export async function renderWithProviders(
  ui: ReactElement,
  opts: { role?: Role | null; client?: QueryClient; backend?: AuthBackend; api?: Partial<Api> } = {},
) {
  resetMockState();
  __setApiForTests(opts.api ? mockApi(opts.api) : null);
  const client = opts.client ?? newTestQueryClient();
  const result = await render(ui, {
    wrapper: ({ children }) => (
      <Providers role={opts.role === undefined ? 'tenant_owner' : opts.role} client={client} {...(opts.backend ? { backend: opts.backend } : {})}>
        {children}
      </Providers>
    ),
  });
  return { ...result, client };
}

/** Sets the route params returned by the mocked `useLocalSearchParams`. */
export function setRouteParams(p: Record<string, string>) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const params = (require('expo-router') as { __params: Record<string, string> }).__params;
  for (const k of Object.keys(params)) delete params[k];
  Object.assign(params, p);
}

/** The mocked expo-router `router` (push/back calls are recorded). */
export function mockRouter() {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return (require('expo-router') as { router: { push: jest.Mock; back: jest.Mock; replace: jest.Mock } }).router;
}
