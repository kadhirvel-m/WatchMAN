'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { isMockMode } from '@/lib/env';
import { COOKIES, SECURE_COOKIE, serializeMockSession } from '@/lib/cookies';
import { requiresMfa } from '@/lib/rbac/permissions';
import { getMe } from '@/lib/auth/session';
import { log } from '@/lib/server/log';

export type AcceptResult = { ok: true; next: string; mfa: boolean } | { ok: false; error: 'validation' | 'expired' | 'revoked' | 'server' };

const schema = z.object({ token: z.string().min(6).max(512).regex(/^[A-Za-z0-9._~-]+$/), locale: z.enum(['en', 'ta']), tokenHash: z.string().min(6).max(512).regex(/^[A-Za-z0-9._~-]+$/).optional() });

async function setLocaleCookie(locale: 'en' | 'ta') {
  (await cookies()).set(COOKIES.locale, locale, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', secure: SECURE_COOKIE });
}

/**
 * Redeems the invitation and stores the chosen language, then reads GET /me. The link is the gateway's signed
 * invitation token (`/invite/<token>`, previewed with GET /public/invitations/{token}); the Supabase invite email
 * template appends `?th={{ .TokenHash }}`, which is redeemed with supabase:auth.verifyOtp({ type: 'invite' }).
 * Without `th` the visitor must already hold the invitee's session (GoTrue's /verify redirect signed them in).
 */
export async function acceptInvite(input: { token: string; locale: 'en' | 'ta'; tokenHash?: string }): Promise<AcceptResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'validation' };
  if (isMockMode) {
    const { findInvite } = await import('@/features/auth-shared-signin/invite-fixtures');
    const inv = findInvite(parsed.data.token);
    if (!inv || inv.state === 'expired' || inv.state === 'accepted') return { ok: false, error: 'expired' };
    if (inv.state === 'revoked') return { ok: false, error: 'revoked' };
    const { getMockDb } = await import('@/mocks/handlers');
    const user = getMockDb().users.find((u) => u.email === inv.demoEmail);
    if (!user) return { ok: false, error: 'server' };
    const store = await cookies();
    store.set(COOKIES.mockSession, serializeMockSession({ uid: user.id, aal: 'aal1' }), { path: '/', httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, maxAge: 60 * 60 * 8 });
    store.delete(COOKIES.tenant);
    await setLocaleCookie(parsed.data.locale);
    const mfa = requiresMfa([user.role]);
    return { ok: true, mfa, next: inv.tenantStatus === 'suspended' ? '/billing' : '/' };
  }
  try {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    if (parsed.data.tokenHash) {
      const { error } = await supabase.auth.verifyOtp({ token_hash: parsed.data.tokenHash, type: 'invite' });
      // Supabase does not distinguish expired from revoked/used invitation tokens.
      if (error) return { ok: false, error: 'expired' };
    }
    const me = await getMe();
    if (!me) return { ok: false, error: 'expired' };
    await setLocaleCookie(parsed.data.locale);
    return { ok: true, mfa: Boolean(me?.mfa_required), next: '/' };
  } catch (err) {
    log.error('invite_accept_failed', { err: String(err) });
    return { ok: false, error: 'server' };
  }
}

/** Signs the current (different) account out and comes back to the invitation. */
export async function switchAccountForInvite(token: string): Promise<void> {
  const safe = /^[A-Za-z0-9._~-]{6,512}$/.test(token) ? token : '';
  const store = await cookies();
  if (!isMockMode) {
    try {
      const { createSupabaseServerClient } = await import('@/lib/supabase/server');
      await (await createSupabaseServerClient()).auth.signOut({ scope: 'local' });
    } catch (err) {
      log.warn('invite_signout_failed', { err: String(err) });
    }
  }
  for (const name of [COOKIES.mockSession, COOKIES.viewAs, COOKIES.viewAsId, COOKIES.tenant]) store.delete(name);
  redirect(safe ? `/invite/${safe}` : '/login');
}
