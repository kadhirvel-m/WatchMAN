import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { isMockMode } from '@/lib/env';
import { COOKIES, isUuid, parseMockSession } from '@/lib/cookies';
import { can, type PermissionRequirement } from '@/lib/rbac/check';
import type { Me, TenantRef } from '@/lib/api/types';
import { adaptGatewayMe, type GatewayMe } from '@/lib/rbac/gateway-adapter';
import { gatewayJson } from '@/lib/server/gateway';
import { log } from '@/lib/server/log';

export interface AuthContext {
  userId: string;
  aal: 'aal1' | 'aal2';
  /** Supabase access token (real mode only). Never sent to client components. */
  accessToken: string | null;
  tenantId: string | null;
  viewAs: string | null;
}

/** Reads the authenticated session from cookies. Uses getUser() (server-verified), not getSession(). */
export const getAuthContext = cache(async (): Promise<AuthContext | null> => {
  const store = await cookies();
  const tenant = store.get(COOKIES.tenant)?.value;
  const viewAs = store.get(COOKIES.viewAs)?.value;
  const common = { tenantId: isUuid(tenant) ? tenant : null, viewAs: isUuid(viewAs) ? viewAs : null };
  if (isMockMode) {
    const s = parseMockSession(store.get(COOKIES.mockSession)?.value);
    return s ? { userId: s.uid, aal: s.aal, accessToken: null, ...common } : null;
  }
  try {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    const { data: userData, error } = await supabase.auth.getUser();
    if (error || !userData.user) return null;
    const [{ data: sessionData }, { data: aalData }] = await Promise.all([
      supabase.auth.getSession(),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
    ]);
    return {
      userId: userData.user.id,
      aal: aalData?.currentLevel === 'aal2' ? 'aal2' : 'aal1',
      accessToken: sessionData.session?.access_token ?? null,
      ...common,
    };
  } catch (err) {
    log.error('auth_context_failed', { err: String(err) });
    return null;
  }
});

/** Current user profile + effective permissions, from the gateway (or mock DB). */
export const getMe = cache(async (): Promise<Me | null> => {
  const auth = await getAuthContext();
  if (!auth) return null;
  if (isMockMode) {
    const { computeMe, getMockDb } = await import('@/mocks/handlers');
    return computeMe(getMockDb(), auth.userId, auth.tenantId, auth.viewAs);
  }
  try {
    const raw = await gatewayJson<GatewayMe | Me>('/me', auth);
    // Already in web shape (e.g. a future gateway version or a test double)?
    if ('permissions' in raw && 'tenants' in raw) return raw;
    const gw = raw as GatewayMe;
    const tenantIds = [...new Set([...(gw.grants ?? []).map((g) => g.tenant_id).filter((x): x is string => !!x), ...(auth.viewAs ? [auth.viewAs] : [])])].slice(0, 25);
    const tenantNames: Record<string, TenantRef> = {};
    await Promise.all(
      tenantIds.map(async (id) => {
        try {
          const t = await gatewayJson<{ id: string; name: string; vertical?: string }>(`/tenants/${encodeURIComponent(id)}`, auth);
          tenantNames[id] = { id, name: t.name, vertical: t.vertical === 'logistics' ? 'logistics' : 'jewellery' };
        } catch {
          /* name unavailable: adapter falls back to a short id */
        }
      }),
    );
    return adaptGatewayMe(gw, { tenantId: auth.tenantId, viewAs: auth.viewAs, tenantNames });
  } catch (err) {
    log.error('me_fetch_failed', { err: String(err) });
    return null;
  }
});

/** Ensures an authenticated session that satisfies MFA policy (P07). */
export async function requireSession(): Promise<{ auth: AuthContext; me: Me }> {
  const auth = await getAuthContext();
  if (!auth) redirect('/login');
  const me = await getMe();
  if (!me) redirect('/login?error=session');
  if (me.mfa_required && auth.aal !== 'aal2') redirect('/mfa');
  return { auth, me };
}

/** Server-side permission guard for pages/layouts. Navigation hiding is cosmetic; this is the gate. */
export async function requirePermission(req: PermissionRequirement): Promise<{ auth: AuthContext; me: Me }> {
  const ctx = await requireSession();
  if (!can(ctx.me.permissions, req)) redirect('/forbidden');
  return ctx;
}
