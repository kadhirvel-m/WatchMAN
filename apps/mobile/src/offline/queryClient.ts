import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient } from '@tanstack/react-query';

import { isApiError } from '@/api/errors';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // The ApiClient already retries transient failures; avoid multiplying retries.
        retry: (count, err) => count < 1 && !(isApiError(err) && !err.retryable),
        staleTime: 15_000,
        gcTime: 24 * 3600_000, // keep for offline persistence
        networkMode: 'offlineFirst',
      },
      mutations: { networkMode: 'online', retry: 0 },
    },
  });
}

/**
 * Persists the last fetched data (alerts, cameras, health, summary, jobs) so the
 * app shows cached data offline. Only non-secret query data is persisted; the
 * cache is cleared on sign-out. Clip/snapshot URLs are signed and short-lived.
 */
export const queryPersister = createAsyncStoragePersister({ storage: AsyncStorage, key: 'wm.query.cache.v1', throttleTime: 2000 });

/** Query keys that are safe and useful to persist. */
export const PERSISTED_ROOTS = new Set([
  'dashboard', 'timeseries', 'alerts', 'alert', 'event', 'deliveries', 'policies', 'threads', 'thread', 'cameras', 'sites', 'siteHealth', 'recorders', 'recorderHealth',
  'escrow', 'quality', 'bandwidth', 'arm', 'schedules', 'snoozes', 'checklist', 'checklistRuns', 'clips', 'evidence', 'inbox', 'summary', 'prefs', 'jobs', 'job', 'parts', 'emergencyConfig', 'emergencies',
]);
