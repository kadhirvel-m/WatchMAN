import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client';
import { useEffect, useState, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { getApi, setLocaleProvider } from '@/api';
import { AuthProvider } from '@/auth/AuthProvider';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { deviceLanguage, i18n, initI18n } from '@/i18n';
import { wireOnlineManager } from '@/offline/network';
import { unregisterPush } from '@/notifications/push';
import { createQueryClient, PERSISTED_ROOTS, queryPersister } from '@/offline/queryClient';
import { useSettings } from '@/settings/store';
import { installGlobalHandler } from '@/telemetry/errorReporter';
import { DemoBridge } from '@/demo/DemoBridge';
import { ToastProvider } from '@/ds/Toast';
import { ThemeProvider } from '@/ds/theme';

initI18n();
wireOnlineManager();
installGlobalHandler();
setLocaleProvider(() => i18n.language);

/** Keeps i18n in sync with the persisted language preference. */
function LanguageSync() {
  const language = useSettings((s) => s.language);
  const hydrated = useSettings((s) => s.hydrated);
  useEffect(() => {
    if (hydrated) initI18n(language ?? deviceLanguage());
  }, [language, hydrated]);
  return null;
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  return (
    <ErrorBoundary where="root">
      <SafeAreaProvider>
        <I18nextProvider i18n={i18n}>
          <PersistQueryClientProvider
            client={queryClient}
            persistOptions={{
              persister: queryPersister,
              maxAge: 24 * 3600_000,
              buster: 'v2',
              dehydrateOptions: {
                shouldDehydrateQuery: (q) => q.state.status === 'success' && PERSISTED_ROOTS.has(String(q.queryKey[0])),
              },
            }}
          >
            <ThemeProvider>
              <LanguageSync />
              <ToastProvider>
                <AuthProvider
                  beforeSignOut={() => unregisterPush(getApi())}
                  onSignedOut={async () => {
                    await queryPersister.removeClient();
                  }}
                >
                  <DemoBridge />
                  {children}
                </AuthProvider>
              </ToastProvider>
            </ThemeProvider>
          </PersistQueryClientProvider>
        </I18nextProvider>
      </SafeAreaProvider>
    </ErrorBoundary>
  );
}
