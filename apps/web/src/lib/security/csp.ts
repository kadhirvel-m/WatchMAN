export interface CspOptions {
  nonce: string;
  isDev: boolean;
  supabaseUrl?: string | undefined;
  /** Add upgrade-insecure-requests (only when served over HTTPS). */
  upgradeInsecure?: boolean;
}

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * Builds a strict, nonce-based Content-Security-Policy.
 * - scripts: only nonce'd scripts (+ whatever they load via 'strict-dynamic')
 * - connect: same origin (the gateway is reached through the /api/v1 BFF proxy) + Supabase (auth/realtime)
 * - frames: none; objects: none; base-uri/form-action locked to self
 */
export function buildCsp({ nonce, isDev, supabaseUrl, upgradeInsecure = !isDev }: CspOptions): string {
  const supabase = originOf(supabaseUrl);
  const supabaseWs = supabase ? supabase.replace(/^http/, 'ws') : null;
  const connect = ["'self'", supabase, supabaseWs].filter(Boolean).join(' ');
  const img = ["'self'", 'data:', 'blob:', supabase].filter(Boolean).join(' ');
  const directives: Record<string, string> = {
    'default-src': "'self'",
    'script-src': `'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    'style-src': "'self' 'unsafe-inline'",
    'img-src': img,
    'media-src': `'self' blob:${supabase ? ` ${supabase}` : ''}`,
    'font-src': "'self' data:",
    'connect-src': isDev ? `${connect} ws: http://localhost:*` : connect,
    'worker-src': "'self' blob:",
    'manifest-src': "'self'",
    'frame-src': "'none'",
    'frame-ancestors': "'none'",
    'object-src': "'none'",
    'base-uri': "'self'",
    'form-action': "'self'",
  };
  const parts = Object.entries(directives).map(([k, v]) => `${k} ${v}`);
  if (upgradeInsecure) parts.push('upgrade-insecure-requests');
  return parts.join('; ');
}
