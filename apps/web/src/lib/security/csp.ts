export interface CspOptions {
  nonce: string;
  isDev: boolean;
  supabaseUrl?: string | undefined;
  /** Add upgrade-insecure-requests (only when served over HTTPS). */
  upgradeInsecure?: boolean;
  /**
   * Extra origins that serve recorded/live video (HLS playlists and segments, MP4 clips), e.g. the media gateway or a
   * signed-URL CDN. Allowed in media-src and connect-src (hls.js fetches segments with XHR). Only exact http(s)
   * origins are kept; paths, wildcards and other schemes are dropped so the policy cannot be widened by mistake.
   */
  mediaOrigins?: readonly string[] | string | undefined;
}

/** Parses WM_MEDIA_ORIGINS-style input (comma/space separated) into exact origins; https only outside dev. */
export function parseMediaOrigins(input: readonly string[] | string | undefined, isDev = false): string[] {
  const raw = typeof input === 'string' ? input.split(/[\s,]+/) : (input ?? []);
  const out = new Set<string>();
  for (const v of raw) {
    if (!v || v.includes('*')) continue;
    const o = originOf(v.trim());
    if (!o || o === 'null') continue;
    if (o.startsWith('https://') || (isDev && o.startsWith('http://'))) out.add(o);
  }
  return [...out];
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
 * - media: same origin, blob: (MSE) + Supabase + configured media origins (WM_MEDIA_ORIGINS)
 * - frames: none; objects: none; base-uri/form-action locked to self
 */
export function buildCsp({ nonce, isDev, supabaseUrl, upgradeInsecure = !isDev, mediaOrigins }: CspOptions): string {
  const supabase = originOf(supabaseUrl);
  const supabaseWs = supabase ? supabase.replace(/^http/, 'ws') : null;
  const media = parseMediaOrigins(mediaOrigins, isDev);
  const connect = ["'self'", supabase, supabaseWs, ...media].filter(Boolean).join(' ');
  const img = ["'self'", 'data:', 'blob:', supabase].filter(Boolean).join(' ');
  const directives: Record<string, string> = {
    'default-src': "'self'",
    'script-src': `'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`,
    'style-src': "'self' 'unsafe-inline'",
    'img-src': img,
    'media-src': ["'self'", 'blob:', supabase, ...media].filter(Boolean).join(' '),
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
