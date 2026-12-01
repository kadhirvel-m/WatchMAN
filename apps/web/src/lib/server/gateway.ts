import 'server-only';
import { serverEnv } from '@/lib/env.server';
import type { AuthContext } from '@/lib/auth/session';
import { ApiError } from '@/lib/api/client';
import type { Problem } from '@/lib/api/types';

/** W3C traceparent for propagation into the gateway (contracts §0). */
export function newTraceparent(): string {
  const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
  return `00-${hex(16)}-${hex(8)}-01`;
}

export function gatewayHeaders(auth: Pick<AuthContext, 'accessToken' | 'tenantId' | 'viewAs'>): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json', traceparent: newTraceparent() };
  if (auth.accessToken) h.Authorization = `Bearer ${auth.accessToken}`;
  if (auth.tenantId) h['X-WM-Tenant-Id'] = auth.tenantId;
  if (auth.viewAs) h['X-WM-View-As'] = auth.viewAs;
  return h;
}

/** Server-to-gateway JSON GET used by Server Components. */
export async function gatewayJson<T>(path: string, auth: AuthContext): Promise<T> {
  const env = serverEnv();
  const res = await fetch(`${env.WM_GATEWAY_URL}/api/v1${path}`, {
    headers: gatewayHeaders(auth),
    cache: 'no-store',
    signal: AbortSignal.timeout(env.WM_GATEWAY_TIMEOUT_MS),
  });
  if (!res.ok) {
    let p: Problem = { title: res.statusText, status: res.status };
    try {
      p = (await res.json()) as Problem;
    } catch {
      /* keep generic */
    }
    throw new ApiError(p);
  }
  return (await res.json()) as T;
}
