import 'server-only';
import { cookies } from 'next/headers';
import { isMockMode } from '@/lib/env';
import { serverEnv } from '@/lib/env.server';
import { COOKIES, isUuid, isViewAsToken, parseMockSession } from '@/lib/cookies';
import { getAuthContext } from '@/lib/auth/session';
import { gatewayHeaders } from './gateway';
import { log } from './log';
import { observeBff, routeLabel } from './metrics';

const FORWARD_REQUEST_HEADERS = ['content-type', 'accept', 'idempotency-key', 'if-match', 'accept-language'];
const FORWARD_RESPONSE_HEADERS = ['content-type', 'content-disposition', 'cache-control', 'etag', 'retry-after', 'content-length', 'x-request-id'];
const MAX_BODY_BYTES = 20 * 1024 * 1024;

function problem(status: number, title: string, detail?: string): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title, status, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store' },
  });
}

/** CSRF defence for cookie-authenticated mutations: require a same-origin request. */
export function isSameOrigin(req: Request): boolean {
  const site = req.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  const origin = req.headers.get('origin');
  if (!origin) return false;
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function isSafePath(segments: string[]): boolean {
  return segments.length > 0 && segments.every((s) => s.length > 0 && s !== '..' && s !== '.' && !s.includes('\\') && !/[\u0000-\u001f]/.test(s));
}

/**
 * Mock mode only: answers a gateway request from the MSW handlers over the in-memory fixture DB
 * (src/mocks/handlers.ts), exactly as the real gateway would be called.
 */
export async function mockGatewayFetch(
  method: string,
  pathAndQuery: string,
  o: { userId: string; tenantId: string | null; viewAs: string | null; headers?: Record<string, string>; body?: BodyInit },
): Promise<Response> {
  const { getResponse } = await import('msw');
  const { createHandlers, getMockDb, MOCK_HEADERS } = await import('@/mocks/handlers');
  const headers = new Headers(o.headers);
  headers.set(MOCK_HEADERS.user, o.userId);
  if (o.tenantId) headers.set(MOCK_HEADERS.tenant, o.tenantId);
  if (o.viewAs) headers.set(MOCK_HEADERS.viewAs, o.viewAs);
  const res = await getResponse(createHandlers(getMockDb), new Request(`http://mock.local/api/v1${pathAndQuery}`, { method, headers, body: o.body }));
  return res ?? problem(404, 'not_found');
}

/**
 * Same-origin backend-for-frontend proxy: browser -> /api/v1/* -> gateway /api/v1/*.
 * Attaches the user's JWT server-side, enforces CSRF + read-only impersonation, adds
 * traceparent, bounds time and body size, and strips hop-by-hop / sensitive headers.
 */
export async function handleBff(req: Request, segments: string[]): Promise<Response> {
  const started = performance.now();
  const path = `/${segments.join('/')}`;
  const method = req.method.toUpperCase();
  const label = routeLabel(path);
  const done = (res: Response) => {
    observeBff(method, label, res.status, (performance.now() - started) / 1000);
    return res;
  };

  if (!isSafePath(segments)) return done(problem(400, 'bad_path'));
  const mutating = method !== 'GET' && method !== 'HEAD';
  if (mutating && !isSameOrigin(req)) return done(problem(403, 'csrf_rejected', 'Cross-site request blocked'));
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > MAX_BODY_BYTES) return done(problem(413, 'payload_too_large'));

  const store = await cookies();
  const viewAs = store.get(COOKIES.viewAs)?.value;
  if (mutating && isViewAsToken(viewAs)) return done(problem(403, 'read_only_impersonation', 'View-as sessions are read-only'));

  const search = new URL(req.url).search;

  if (isMockMode) {
    const s = parseMockSession(store.get(COOKIES.mockSession)?.value);
    if (!s) return done(problem(401, 'unauthenticated'));
    const fwd: Record<string, string> = {};
    for (const h of FORWARD_REQUEST_HEADERS) {
      const v = req.headers.get(h);
      if (v) fwd[h] = v;
    }
    const tenant = store.get(COOKIES.tenant)?.value;
    const res = await mockGatewayFetch(method, `${path}${search}`, {
      userId: s.uid,
      tenantId: isUuid(tenant) ? tenant : null,
      viewAs: isViewAsToken(viewAs) ? viewAs : null,
      headers: fwd,
      body: mutating ? await req.arrayBuffer() : undefined,
    });
    return done(res);
  }

  const auth = await getAuthContext();
  if (!auth?.accessToken) return done(problem(401, 'unauthenticated'));
  const env = serverEnv();
  const headers = new Headers(gatewayHeaders(auth));
  for (const h of FORWARD_REQUEST_HEADERS) {
    const v = req.headers.get(h);
    if (v) headers.set(h, v);
  }
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) headers.set('X-Forwarded-For', fwd.split(',')[0]!.trim());

  // The active tenant travels as X-WM-Tenant-Id (contract v1.1 R7) and the support view-as token as
  // X-WM-View-As (gatewayHeaders); the query string is forwarded untouched. RLS + gateway checks
  // still enforce membership (P05).
  const target = new URL(`${env.WM_GATEWAY_URL}/api/v1${path}${search}`);
  try {
    const upstream = await fetch(target, {
      method,
      headers,
      body: mutating ? req.body : undefined,
      // @ts-expect-error -- `duplex` is required by undici for streamed request bodies
      duplex: mutating ? 'half' : undefined,
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(env.WM_GATEWAY_TIMEOUT_MS * (path.endsWith('/upload') || path.includes('/discover') || path.startsWith('/assistant/') ? 8 : 1)),
    });
    const out = new Headers({ 'Cache-Control': 'no-store' });
    for (const h of FORWARD_RESPONSE_HEADERS) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    if (upstream.status >= 500) log.warn('gateway_5xx', { path: label, status: upstream.status, trace: headers.get('traceparent') });
    return done(new Response(upstream.body, { status: upstream.status, headers: out }));
  } catch (err) {
    const timeout = err instanceof DOMException && err.name === 'TimeoutError';
    log.error('gateway_unreachable', { path: label, err: String(err), timeout });
    return done(problem(timeout ? 504 : 502, timeout ? 'gateway_timeout' : 'gateway_unavailable', 'The WatchMAN service is temporarily unavailable. Please retry.'));
  }
}
