import 'server-only';
import { serverEnv } from '@/lib/env.server';
import type { AuthContext } from '@/lib/auth/session';
import { ApiError, buildUrl, fillPath } from '@/lib/api/client';
import type { BodyOf, Problem, QueryOf, ResponseOf, RoutesWith } from '@/lib/api/types';

/** W3C traceparent for propagation into the gateway (contracts §0). */
export function newTraceparent(): string {
  const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `00-${hex(16)}-${hex(8)}-01`;
}

/** Headers for a gateway call on behalf of the session: JWT, active tenant (R7) and read-only view-as token. */
export function gatewayHeaders(auth: Pick<AuthContext, 'accessToken' | 'tenantId' | 'viewAs'>, opts: { viewAs?: boolean } = {}): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json', traceparent: newTraceparent() };
  if (auth.accessToken) h.Authorization = `Bearer ${auth.accessToken}`;
  const viewing = Boolean(auth.viewAs) && opts.viewAs !== false;
  // Under view-as the token pins the tenant; sending the staff member's own tenant could conflict.
  if (auth.tenantId && !viewing) h['X-WM-Tenant-Id'] = auth.tenantId;
  if (viewing) h['X-WM-View-As'] = auth.viewAs!;
  return h;
}

async function call<R>(method: 'GET' | 'POST' | 'DELETE', path: string, auth: AuthContext, init: { query?: Record<string, string>; body?: unknown; viewAs?: boolean } = {}): Promise<R> {
  const env = serverEnv();
  const headers = gatewayHeaders(auth, { viewAs: init.viewAs });
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method === 'POST') headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(buildUrl(path, init.query, `${env.WM_GATEWAY_URL}/api/v1`), {
    method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
    redirect: 'manual',
    signal: AbortSignal.timeout(env.WM_GATEWAY_TIMEOUT_MS),
  });
  if (!res.ok) {
    let p: Problem = { title: res.statusText, status: res.status };
    try {
      p = { ...((await res.json()) as Problem), status: res.status };
    } catch {
      /* keep generic */
    }
    throw new ApiError(p);
  }
  if (res.status === 204) return undefined as R;
  return (await res.json()) as R;
}

/** Contract-typed server-to-gateway GET used by Server Components and server actions. */
export function gatewayGet<R extends RoutesWith<'get'>>(route: R, auth: AuthContext, o: { params?: Record<string, string>; query?: QueryOf<R, 'get'> } = {}): Promise<ResponseOf<R, 'get'>> {
  return call('GET', fillPath(route, o.params), auth, { query: o.query as Record<string, string> | undefined });
}
export function gatewayPost<R extends RoutesWith<'post'>>(route: R, auth: AuthContext, o: { params?: Record<string, string>; body?: BodyOf<R, 'post'>; viewAs?: boolean } = {}): Promise<ResponseOf<R, 'post'>> {
  return call('POST', fillPath(route, o.params), auth, { body: o.body, viewAs: o.viewAs });
}
export function gatewayDelete<R extends RoutesWith<'delete'>>(route: R, auth: AuthContext, o: { params?: Record<string, string>; viewAs?: boolean } = {}): Promise<ResponseOf<R, 'delete'>> {
  return call('DELETE', fillPath(route, o.params), auth, { viewAs: o.viewAs });
}
