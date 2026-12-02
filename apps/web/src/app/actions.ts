'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { isMockMode } from '@/lib/env';
import { COOKIES, SECURE_COOKIE, isUuid } from '@/lib/cookies';
import { getAuthContext, getMe } from '@/lib/auth/session';
import { can } from '@/lib/rbac/check';
import { gatewayDelete, gatewayPost } from '@/lib/server/gateway';
import type { Impersonation } from '@/lib/api/types';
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
  for (const name of [COOKIES.mockSession, COOKIES.viewAs, COOKIES.viewAsId, COOKIES.tenant]) store.delete(name);
  redirect('/login');
}

export async function switchTenant(tenantId: string): Promise<void> {
  const me = await getMe();
  if (!me || !isUuid(tenantId) || !me.tenants.some((t) => t.id === tenantId)) return;
  (await cookies()).set(COOKIES.tenant, tenantId, { path: '/', httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, maxAge: 60 * 60 * 24 * 30 });
}

const viewAsSchema = z.object({ tenantId: z.string().uuid(), userId: z.string().uuid(), reason: z.string().trim().min(5).max(300) });

/**
 * Read-only support view-as (POST /admin/impersonations, platform:impersonate). The gateway returns a
 * token that the BFF sends as X-WM-View-As; the session is GET-only, tenant-confined and audited, and
 * expires after 30 minutes.
 */
export async function startViewAs(input: { tenantId: string; userId: string; reason: string }): Promise<{ ok: boolean; error?: string }> {
  const parsed = viewAsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'validation' };
  const me = await getMe();
  const auth = await getAuthContext();
  if (!me || !auth || !can(me.permissions, 'admin:impersonate')) return { ok: false, error: 'forbidden' };
  if (auth.viewAs) return { ok: false, error: 'validation' };
  const body = { tenant_id: parsed.data.tenantId, user_id: parsed.data.userId, reason: parsed.data.reason, duration_minutes: VIEW_AS_TTL_S / 60 };
  let started: Impersonation;
  try {
    if (isMockMode) {
      const { mockGatewayFetch } = await import('@/lib/server/bff');
      const res = await mockGatewayFetch('POST', '/admin/impersonations', { userId: auth.userId, tenantId: null, viewAs: null, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) return { ok: false, error: res.status === 403 ? 'forbidden' : res.status === 404 ? 'notFound' : res.status === 422 ? 'validation' : 'server' };
      started = (await res.json()) as Impersonation;
    } else {
      started = await gatewayPost('/admin/impersonations', auth, { body, viewAs: false });
    }
  } catch (err) {
    const status = (err as { status?: number }).status;
    log.warn('view_as_start_failed', { status });
    return { ok: false, error: status === 403 ? 'forbidden' : status === 404 ? 'notFound' : status === 422 ? 'validation' : 'server' };
  }
  const store = await cookies();
  const opts = { path: '/', httpOnly: true, sameSite: 'strict' as const, secure: SECURE_COOKIE, maxAge: VIEW_AS_TTL_S };
  store.set(COOKIES.viewAs, started.token, opts);
  store.set(COOKIES.viewAsId, started.id, opts);
  return { ok: true };
}

export async function endViewAs(): Promise<void> {
  const auth = await getAuthContext();
  const store = await cookies();
  const impId = store.get(COOKIES.viewAsId)?.value;
  if (auth?.viewAs && isUuid(impId)) {
    try {
      if (isMockMode) {
        const { mockGatewayFetch } = await import('@/lib/server/bff');
        await mockGatewayFetch('DELETE', `/admin/impersonations/${encodeURIComponent(impId)}`, { userId: auth.userId, tenantId: null, viewAs: null });
      } else {
        await gatewayDelete('/admin/impersonations/{id}', auth, { params: { id: impId }, viewAs: false });
      }
    } catch (err) {
      log.warn('view_as_end_failed', { err: String(err) });
    }
  }
  store.delete(COOKIES.viewAs);
  store.delete(COOKIES.viewAsId);
  redirect('/admin');
}
