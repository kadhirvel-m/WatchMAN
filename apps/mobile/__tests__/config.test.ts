import { assertAllowedUrl, buildConfig, ConfigError, hostAllowed } from '@/config/env';

describe('config / host allow-list', () => {
  it('matches exact hosts and wildcard subdomains only', () => {
    expect(hostAllowed('api.watchman.in', ['api.watchman.in'])).toBe(true);
    expect(hostAllowed('API.WATCHMAN.IN.', ['api.watchman.in'])).toBe(true);
    expect(hostAllowed('x.watchman.in', ['*.watchman.in'])).toBe(true);
    expect(hostAllowed('watchman.in', ['*.watchman.in'])).toBe(false);
    expect(hostAllowed('evilwatchman.in', ['*.watchman.in'])).toBe(false);
    expect(hostAllowed('api.watchman.in.evil.com', ['api.watchman.in'])).toBe(false);
  });

  it('rejects insecure schemes, credentials in URLs and unknown hosts', () => {
    expect(() => assertAllowedUrl('http://api.watchman.in', ['api.watchman.in'])).toThrow(ConfigError);
    expect(() => assertAllowedUrl('https://u:p@api.watchman.in', ['api.watchman.in'])).toThrow(/Credentials/);
    expect(() => assertAllowedUrl('https://other.in', ['api.watchman.in'])).toThrow(/allow-list/);
    expect(assertAllowedUrl('http://localhost:8080', ['localhost'], { allowLocalHttp: true }).port).toBe('8080');
  });

  it('requires API, allow-list and Supabase settings outside mock mode', () => {
    expect(() => buildConfig({ EXPO_PUBLIC_WM_ENV: 'production' })).toThrow(/API_BASE_URL/);
    expect(() =>
      buildConfig({ EXPO_PUBLIC_WM_ENV: 'production', EXPO_PUBLIC_WM_API_BASE_URL: 'https://api.watchman.in', EXPO_PUBLIC_WM_API_HOST_ALLOWLIST: 'api.watchman.in' }),
    ).toThrow(/SUPABASE/);
    const cfg = buildConfig({
      EXPO_PUBLIC_WM_ENV: 'production',
      EXPO_PUBLIC_WM_API_BASE_URL: 'https://api.watchman.in/',
      EXPO_PUBLIC_WM_API_HOST_ALLOWLIST: 'api.watchman.in',
      EXPO_PUBLIC_SUPABASE_URL: 'https://sb.watchman.in',
      EXPO_PUBLIC_SUPABASE_ANON_KEY: 'public-anon',
    });
    expect(cfg.apiBaseUrl).toBe('https://api.watchman.in');
    expect(cfg.sentryDsn).toBeNull();
    expect(Object.isFrozen(cfg)).toBe(true);
  });

  it('refuses mock mode in production and http in production', () => {
    expect(() => buildConfig({ EXPO_PUBLIC_WM_MOCK: '1', EXPO_PUBLIC_WM_ENV: 'production' })).toThrow(/Mock mode/);
    expect(() =>
      buildConfig({
        EXPO_PUBLIC_WM_ENV: 'production',
        EXPO_PUBLIC_WM_API_BASE_URL: 'http://localhost:8080',
        EXPO_PUBLIC_WM_API_HOST_ALLOWLIST: 'localhost',
        EXPO_PUBLIC_SUPABASE_URL: 'x',
        EXPO_PUBLIC_SUPABASE_ANON_KEY: 'y',
      }),
    ).toThrow(/Insecure/);
  });

  it('runs without a backend in mock mode', () => {
    const cfg = buildConfig({ EXPO_PUBLIC_WM_MOCK: '1' });
    expect(cfg.mock).toBe(true);
    expect(cfg.apiHostAllowlist).toContain('mock.watchman.invalid');
  });
});
