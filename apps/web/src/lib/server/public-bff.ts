import 'server-only';
import { isMockMode } from '@/lib/env';
import { serverEnv } from '@/lib/env.server';
import { isSafePath, isSameOrigin } from './bff';
import { log } from './log';

/**
 * Same-origin proxy for the gateway's no-login root operations: browser -> /api/public/* -> gateway /public/*.
 * Only the contract's public operations are forwarded (allow-list below); no session cookie or token is attached,
 * the client IP travels as X-Forwarded-For (the gateway rate-limits and logs it masked), and POSTs must be
 * same-origin. In mock mode the request is answered by the MSW public handlers (src/mocks/public.ts).
 */
const ALLOWED: { method: 'GET' | 'POST'; re: RegExp }[] = [
  { method: 'GET', re: /^\/verify\/[0-9a-fA-F]{64}$/ },
  { method: 'POST', re: /^\/live-shares\/[A-Za-z0-9_-]{1,128}\/session$/ },
  { method: 'GET', re: /^\/proof\/[A-Za-z0-9_-]{1,128}$/ },
  { method: 'POST', re: /^\/privacy-requests$/ },
  { method: 'GET', re: /^\/signage\/[A-Za-z0-9_-]{4,64}$/ },
  { method: 'GET', re: /^\/invitations\/[A-Za-z0-9._~-]{6,512}$/ },
];
const MAX_BODY_BYTES = 16 * 1024;
const FORWARD_RESPONSE_HEADERS = ['content-type', 'retry-after', 'x-request-id'];

function problem(status: number, title: string): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title, status }), { status, headers: { 'Content-Type': 'application/problem+json', 'Cache-Control': 'no-store' } });
}

export function isAllowedPublic(method: string, path: string): boolean {
  return ALLOWED.some((a) => a.method === method && a.re.test(path));
}

export async function handlePublic(req: Request, segments: string[]): Promise<Response> {
  const method = req.method.toUpperCase();
  const path = `/${segments.join('/')}`;
  if (!isSafePath(segments) || !isAllowedPublic(method, path)) return problem(404, 'not_found');
  const mutating = method === 'POST';
  if (mutating && !isSameOrigin(req)) return problem(403, 'csrf_rejected');
  if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return problem(413, 'payload_too_large');
  const body = mutating ? await req.arrayBuffer() : undefined;
  if (body && body.byteLength > MAX_BODY_BYTES) return problem(413, 'payload_too_large');
  const headers = new Headers({ Accept: 'application/json' });
  if (mutating) headers.set('Content-Type', 'application/json');
  const lang = req.headers.get('accept-language');
  if (lang) headers.set('Accept-Language', lang);
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) headers.set('X-Forwarded-For', fwd.split(',')[0]!.trim());

  if (isMockMode) {
    const { getResponse } = await import('msw');
    const { createHandlers, getMockDb } = await import('@/mocks/handlers');
    const res = await getResponse(createHandlers(getMockDb), new Request(`http://mock.local/public${path}`, { method, headers, body }));
    return res ?? problem(404, 'not_found');
  }

  const env = serverEnv();
  try {
    const upstream = await fetch(new URL(`${env.WM_GATEWAY_URL}/public${path}`), { method, headers, body, cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(env.WM_GATEWAY_TIMEOUT_MS) });
    const out = new Headers({ 'Cache-Control': 'no-store' });
    for (const h of FORWARD_RESPONSE_HEADERS) {
      const v = upstream.headers.get(h);
      if (v) out.set(h, v);
    }
    return new Response(upstream.body, { status: upstream.status, headers: out });
  } catch (err) {
    const timeout = err instanceof DOMException && err.name === 'TimeoutError';
    log.error('gateway_unreachable', { path: '/public', err: String(err), timeout });
    return problem(timeout ? 504 : 502, timeout ? 'gateway_timeout' : 'gateway_unavailable');
  }
}

/**
 * For server components (invitation preview, signage notice): runs a public GET through the same allow-list and
 * gateway proxy as the browser (MSW handlers in mock mode), forwarding the visitor's IP and language.
 */
export async function getPublicOnServer<T>(segments: string[], from: Headers): Promise<{ ok: true; data: T } | { ok: false; status: number }> {
  const headers = new Headers();
  const fwd = from.get('x-forwarded-for') ?? from.get('x-real-ip');
  if (fwd) headers.set('x-forwarded-for', fwd);
  const lang = from.get('accept-language');
  if (lang) headers.set('accept-language', lang);
  const res = await handlePublic(new Request(`http://internal.invalid/api/public/${segments.map(encodeURIComponent).join('/')}`, { method: 'GET', headers }), segments);
  if (!res.ok) return { ok: false, status: res.status };
  try {
    return { ok: true, data: (await res.json()) as T };
  } catch {
    return { ok: false, status: 502 };
  }
}
