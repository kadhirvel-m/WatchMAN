'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { isMockMode } from '@/lib/env';
import { COOKIES, SECURE_COOKIE, isUuid } from '@/lib/cookies';
import { getAuthContext, getMe } from '@/lib/auth/session';
import { can } from '@/lib/rbac/check';
import { serverEnv } from '@/lib/env.server';
import { gatewayHeaders } from '@/lib/server/gateway';
import { log } from '@/lib/server/log';

const VIEW_AS_TTL_S = 30 * 60;

export async function signOut(): Promise<void> {
  const store = await cookies();
  if (!isMockMode) {
    try {
      const { createSupabaseServerClient } = await import('@/lib/supabase/server');
      const supabase = await createSupabaseServerClient();
      await supabase.auth.signOut({ scope: 'local' });
    } catch (err) {
      log.warn('signout_failed', { err: String(err) });
    }
  }
  for (const name of [COOKIES.mockSession, COOKIES.viewAs, COOKIES.tenant]) store.delete(name);
  redirect('/login');
}

export async function switchTenant(tenantId: string): Promise<void> {
  const me = await getMe();
  if (!me || !isUuid(tenantId) || !me.tenants.some((t) => t.id === tenantId)) return;
  (await cookies()).set(COOKIES.tenant, tenantId, { path: '/', httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, maxAge: 60 * 60 * 24 * 30 });
}

const viewAsSchema = z.object({ tenantId: z.string().uuid(), reason: z.string().trim().min(5).max(300) });

/** Read-only impersonation ("view as") with audit. Expires automatically after 30 minutes. */
export async function startViewAs(input: { tenantId: string; reason: string }): Promise<{ ok: boolean; error?: string }> {
  const parsed = viewAsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'validation' };
  const me = await getMe();
  const auth = await getAuthContext();
  if (!me || !auth || !can(me.permissions, 'admin:impersonate')) return { ok: false, error: 'forbidden' };
  if (isMockMode) {
    const { getMockDb } = await import('@/mocks/handlers');
    const db = getMockDb();
    const tenant = db.tenants.find((t) => t.id === parsed.data.tenantId);
    if (!tenant) return { ok: false, error: 'notFound' };
    db.audit.unshift({ id: crypto.randomUUID(), at: new Date().toISOString(), actor_name: me.user.full_name, actor_role: me.roles[0] ?? '', tenant_name: tenant.name, action: 'impersonation.start', resource: 'tenant', resource_id: tenant.id, ip: null, via_impersonation: true, details: { mode: 'read_only', reason: parsed.data.reason } });
  } else {
    const env = serverEnv();
    const res = await fetch(`${env.WM_GATEWAY_URL}/api/v1/admin/impersonations`, {
      method: 'POST',
      headers: { ...gatewayHeaders(auth), 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ tenant_id: parsed.data.tenantId, reason: parsed.data.reason, mode: 'read_only', ttl_s: VIEW_AS_TTL_S }),
      signal: AbortSignal.timeout(env.WM_GATEWAY_TIMEOUT_MS),
    }).catch(() => null);
    if (!res?.ok) return { ok: false, error: res?.status === 403 ? 'forbidden' : 'server' };
  }
  (await cookies()).set(COOKIES.viewAs, parsed.data.tenantId, { path: '/', httpOnly: true, sameSite: 'strict', secure: SECURE_COOKIE, maxAge: VIEW_AS_TTL_S });
  return { ok: true };
}

export async function endViewAs(): Promise<void> {
  const auth = await getAuthContext();
  const store = await cookies();
  if (auth?.viewAs && !isMockMode) {
    const env = serverEnv();
    await fetch(`${env.WM_GATEWAY_URL}/api/v1/admin/impersonations/current`, { method: 'DELETE', headers: gatewayHeaders(auth), signal: AbortSignal.timeout(5000) }).catch(() => null);
  }
  store.delete(COOKIES.viewAs);
  redirect('/admin');
}
