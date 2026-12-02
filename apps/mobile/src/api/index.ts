import Constants from 'expo-constants';

import { getConfig } from '@/config/env';

import { ApiClient, type FetchLike } from './client';
import { createApi, type Api } from './endpoints';
import { createMockFetch } from './mock/mockFetch';

export * from './types';
export { ApiError, isApiError } from './errors';
export type { Api, FileRef } from './endpoints';

type TokenProvider = { getAccessToken: () => Promise<string | null>; refresh: () => Promise<boolean> };

let tokenProvider: TokenProvider = { getAccessToken: async () => null, refresh: async () => false };
let localeProvider: () => string = () => 'en';
let tenantProvider: () => string | null = () => null;
let instance: Api | null = null;

/** Called by the auth layer so the client can attach (and refresh) the Supabase JWT. */
export function setTokenProvider(p: TokenProvider): void {
  tokenProvider = p;
}
export function setLocaleProvider(p: () => string): void {
  localeProvider = p;
}
/** Set by the auth layer after /me: the active tenant sent as X-WM-Tenant-Id. */
export function setActiveTenant(id: string | null): void {
  tenantProvider = () => id;
}

export function buildApi(fetchImpl?: FetchLike): Api {
  const cfg = getConfig();
  const client = new ApiClient({
    baseUrl: cfg.apiBaseUrl,
    hostAllowlist: cfg.apiHostAllowlist,
    fetchImpl: fetchImpl ?? (cfg.mock ? createMockFetch({ latencyMs: cfg.environment === 'test' ? 0 : 250 }) : undefined),
    getAccessToken: () => tokenProvider.getAccessToken(),
    onUnauthorized: () => tokenProvider.refresh(),
    timeoutMs: cfg.requestTimeoutMs,
    allowLocalHttp: cfg.environment === 'development',
    locale: () => localeProvider(),
    tenantId: () => tenantProvider(),
    userAgent: `watchman-mobile/${Constants.expoConfig?.version ?? '0'}`,
  });
  return createApi(client);
}

export function getApi(): Api {
  instance ??= buildApi();
  return instance;
}

/** Test hook. */
export function __setApiForTests(api: Api | null): void {
  instance = api;
}
