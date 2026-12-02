/**
 * Runtime configuration for the mobile app.
 *
 * Only EXPO_PUBLIC_* variables are available in the bundle and they are, by
 * definition, PUBLIC. Never put secrets here: the Supabase anon key and the
 * Sentry DSN are public identifiers protected by RLS / server-side rules.
 *
 * Each variable is referenced literally (process.env.EXPO_PUBLIC_X) because
 * babel-preset-expo only inlines literal member expressions.
 */
import { z } from 'zod';

export type AppConfig = Readonly<{
  mock: boolean;
  apiBaseUrl: string;
  apiHostAllowlist: readonly string[];
  mediaHostAllowlist: readonly string[];
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  sentryDsn: string | null;
  environment: 'development' | 'preview' | 'production' | 'test';
  requestTimeoutMs: number;
}>;

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

const csv = (v: string | undefined): string[] =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

/** Matches `host` against an allow-list. Entries may be exact hosts or `*.example.com` wildcards. */
export function hostAllowed(host: string, allowlist: readonly string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return allowlist.some((entry) => {
    if (entry.startsWith('*.')) {
      const suffix = entry.slice(1); // ".example.com"
      return h.endsWith(suffix) && h.length > suffix.length;
    }
    return h === entry;
  });
}

/**
 * Validates that a URL is https and its host is allow-listed. `http` is only
 * permitted for localhost in development (Expo Go against a local gateway).
 */
export function assertAllowedUrl(
  raw: string,
  allowlist: readonly string[],
  opts: { allowLocalHttp?: boolean } = {},
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(`Invalid URL`);
  }
  const isLocal = ['localhost', '127.0.0.1', '10.0.2.2'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(opts.allowLocalHttp && isLocal && url.protocol === 'http:')) {
    throw new ConfigError(`Insecure URL scheme rejected: ${url.protocol}`);
  }
  if (url.username || url.password) throw new ConfigError('Credentials in URL are not allowed');
  if (!hostAllowed(url.hostname, allowlist)) {
    throw new ConfigError(`Host not in allow-list: ${url.hostname}`);
  }
  return url;
}

const EnvSchema = z.object({
  EXPO_PUBLIC_WM_MOCK: z.string().optional(),
  EXPO_PUBLIC_WM_API_BASE_URL: z.string().optional(),
  EXPO_PUBLIC_WM_API_HOST_ALLOWLIST: z.string().optional(),
  EXPO_PUBLIC_WM_MEDIA_HOST_ALLOWLIST: z.string().optional(),
  EXPO_PUBLIC_SUPABASE_URL: z.string().optional(),
  EXPO_PUBLIC_SUPABASE_ANON_KEY: z.string().optional(),
  EXPO_PUBLIC_SENTRY_DSN: z.string().optional(),
  EXPO_PUBLIC_WM_ENV: z.enum(['development', 'preview', 'production', 'test']).optional(),
  EXPO_PUBLIC_WM_REQUEST_TIMEOUT_MS: z.string().regex(/^\d+$/).optional(),
});

type RawEnv = z.infer<typeof EnvSchema>;

function readRawEnv(): RawEnv {
  return EnvSchema.parse({
    EXPO_PUBLIC_WM_MOCK: process.env.EXPO_PUBLIC_WM_MOCK,
    EXPO_PUBLIC_WM_API_BASE_URL: process.env.EXPO_PUBLIC_WM_API_BASE_URL,
    EXPO_PUBLIC_WM_API_HOST_ALLOWLIST: process.env.EXPO_PUBLIC_WM_API_HOST_ALLOWLIST,
    EXPO_PUBLIC_WM_MEDIA_HOST_ALLOWLIST: process.env.EXPO_PUBLIC_WM_MEDIA_HOST_ALLOWLIST,
    EXPO_PUBLIC_SUPABASE_URL: process.env.EXPO_PUBLIC_SUPABASE_URL,
    EXPO_PUBLIC_SUPABASE_ANON_KEY: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
    EXPO_PUBLIC_SENTRY_DSN: process.env.EXPO_PUBLIC_SENTRY_DSN,
    EXPO_PUBLIC_WM_ENV: process.env.EXPO_PUBLIC_WM_ENV,
    EXPO_PUBLIC_WM_REQUEST_TIMEOUT_MS: process.env.EXPO_PUBLIC_WM_REQUEST_TIMEOUT_MS,
  });
}

/** Builds and validates the config. Throws ConfigError on an unsafe production config. */
export function buildConfig(raw: RawEnv = readRawEnv()): AppConfig {
  const mock = raw.EXPO_PUBLIC_WM_MOCK === '1' || raw.EXPO_PUBLIC_WM_MOCK === 'true';
  const environment = raw.EXPO_PUBLIC_WM_ENV ?? (process.env.NODE_ENV === 'test' ? 'test' : 'development');
  const apiHostAllowlist = csv(raw.EXPO_PUBLIC_WM_API_HOST_ALLOWLIST);
  const mediaHostAllowlist = csv(raw.EXPO_PUBLIC_WM_MEDIA_HOST_ALLOWLIST);
  const apiBaseUrl = (raw.EXPO_PUBLIC_WM_API_BASE_URL ?? (mock ? 'https://mock.watchman.invalid' : '')).replace(/\/+$/, '');

  if (!mock) {
    if (!apiBaseUrl) throw new ConfigError('EXPO_PUBLIC_WM_API_BASE_URL is required');
    if (apiHostAllowlist.length === 0) throw new ConfigError('EXPO_PUBLIC_WM_API_HOST_ALLOWLIST is required');
    assertAllowedUrl(apiBaseUrl, apiHostAllowlist, { allowLocalHttp: environment === 'development' });
    if (!raw.EXPO_PUBLIC_SUPABASE_URL || !raw.EXPO_PUBLIC_SUPABASE_ANON_KEY) {
      throw new ConfigError('EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY are required');
    }
  }
  if (mock && environment === 'production') {
    throw new ConfigError('Mock mode is not allowed in production builds');
  }

  return Object.freeze({
    mock,
    apiBaseUrl,
    apiHostAllowlist: Object.freeze(mock && apiHostAllowlist.length === 0 ? ['mock.watchman.invalid'] : apiHostAllowlist),
    mediaHostAllowlist: Object.freeze(mediaHostAllowlist),
    supabaseUrl: raw.EXPO_PUBLIC_SUPABASE_URL ?? null,
    supabaseAnonKey: raw.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? null,
    sentryDsn: raw.EXPO_PUBLIC_SENTRY_DSN?.trim() || null,
    environment,
    requestTimeoutMs: raw.EXPO_PUBLIC_WM_REQUEST_TIMEOUT_MS ? Number(raw.EXPO_PUBLIC_WM_REQUEST_TIMEOUT_MS) : 15_000,
  });
}

let cached: AppConfig | null = null;
export function getConfig(): AppConfig {
  cached ??= buildConfig();
  return cached;
}

/** Test hook: reset the memoised config. */
export function __resetConfigForTests(): void {
  cached = null;
}
