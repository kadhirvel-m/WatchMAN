import { NextResponse, type NextRequest } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { buildCsp } from '@/lib/security/csp';
import { isMockMode, hasSupabase, publicEnv } from '@/lib/env';
import { COOKIES, parseMockSession } from '@/lib/cookies';

/**
 * Pre-session and no-login routes. Keep in sync with the `auth`-shell screens of src/lib/screens/auth-shared.ts
 * (checked by src/lib/screens/screens.test.ts); /mfa and /mfa/setup stay private (they need the first factor).
 */
export const PUBLIC_PREFIXES = [
  '/login', '/auth/', '/offline', '/forbidden',
  '/forgot-password', '/reset-password', '/invite/', '/session-expired', '/locked',
  '/verify', '/share/', '/proof/', '/privacy-request/',
];

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`)) || pathname === '/auth';
}

/**
 * Runs before every page request:
 * 1. per-request CSP nonce (script-src 'nonce-…' 'strict-dynamic')
 * 2. Supabase session refresh (rotating refresh tokens, P06)
 * 3. coarse auth redirect (fine-grained permission checks happen server-side in each layout/page)
 */
export async function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isHttps = request.nextUrl.protocol === 'https:' || request.headers.get('x-forwarded-proto') === 'https';
  const csp = buildCsp({ nonce, isDev: process.env.NODE_ENV === 'development', supabaseUrl: publicEnv.NEXT_PUBLIC_SUPABASE_URL, upgradeInsecure: isHttps, mediaOrigins: process.env.WM_MEDIA_ORIGINS });

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', csp);

  let response = NextResponse.next({ request: { headers: requestHeaders } });
  let authenticated = false;

  if (isMockMode) {
    authenticated = parseMockSession(request.cookies.get(COOKIES.mockSession)?.value) !== null;
  } else if (hasSupabase) {
    const supabase = createServerClient(publicEnv.NEXT_PUBLIC_SUPABASE_URL!, publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (list) => {
          list.forEach(({ name, value }) => request.cookies.set(name, value));
          response = NextResponse.next({ request: { headers: requestHeaders } });
          list.forEach(({ name, value, options }) => response.cookies.set(name, value, { ...options, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' }));
        },
      },
    });
    try {
      const { data } = await supabase.auth.getUser();
      authenticated = Boolean(data.user);
    } catch {
      authenticated = false;
    }
  }

  const { pathname, search } = request.nextUrl;
  if (!authenticated && !isPublicPath(pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = pathname !== '/' ? `?next=${encodeURIComponent(pathname + search)}` : '';
    const redirect = NextResponse.redirect(url);
    redirect.headers.set('Content-Security-Policy', csp);
    return redirect;
  }

  response.headers.set('Content-Security-Policy', csp);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api/|_next/static|_next/image|healthz|readyz|metrics|favicon.ico|icons/|manifest.webmanifest|sw.js|mockServiceWorker.js|robots.txt).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
