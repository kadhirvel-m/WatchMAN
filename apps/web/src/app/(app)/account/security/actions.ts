'use server';
import { z } from 'zod';
import { isMockMode } from '@/lib/env';
import { getAuthContext, getMe } from '@/lib/auth/session';
import { gatewayPost } from '@/lib/server/gateway';
import { createLimiter } from '@/lib/server/rate-limit';
import { log } from '@/lib/server/log';

export type ChangePasswordResult = { ok: true; signedOutOthers: boolean } | { ok: false; error: 'validation' | 'wrongCurrent' | 'samePassword' | 'weak' | 'locked' | 'session' | 'server'; retryAfterS?: number };

const schema = z.object({ current: z.string().min(1).max(128), next: z.string().min(10).max(128), signOutOthers: z.boolean() });
// Re-checking the current password is a sign-in attempt: same P07 budget (5 per user per 15 min).
const limiter = createLimiter(5, 15 * 60_000);

/**
 * Change password from inside the app: verify the current password (supabase:auth.signInWithPassword), set the new one
 * (supabase:auth.updateUser) and optionally sign out every other session (signOut scope others + POST /auth/revoke-session).
 */
export async function changePassword(input: { current: string; next: string; signOutOthers: boolean }): Promise<ChangePasswordResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'validation' };
  const auth = await getAuthContext();
  const me = await getMe();
  if (!auth || !me) return { ok: false, error: 'session' };
  if (me.view_as) return { ok: false, error: 'validation' };
  const gate = limiter.hit(me.user.id);
  if (!gate.allowed) return { ok: false, error: 'locked', retryAfterS: gate.retryAfterS };
  const { current, next, signOutOthers } = parsed.data;
  if (current === next) return { ok: false, error: 'samePassword' };
  if (isMockMode) {
    const { MOCK_PASSWORD } = await import('@/mocks/fixtures');
    if (current !== MOCK_PASSWORD) return { ok: false, error: 'wrongCurrent' };
    limiter.reset(me.user.id);
    // The demo keeps the shared demo password so every persona can still sign in.
    return { ok: true, signedOutOthers: signOutOthers };
  }
  try {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    if (!me.user.email) return { ok: false, error: 'validation' };
    const check = await supabase.auth.signInWithPassword({ email: me.user.email, password: current });
    if (check.error) return { ok: false, error: 'wrongCurrent' };
    limiter.reset(me.user.id);
    const { error } = await supabase.auth.updateUser({ password: next });
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === 'same_password') return { ok: false, error: 'samePassword' };
      if (code === 'weak_password') return { ok: false, error: 'weak' };
      return { ok: false, error: 'server' };
    }
    let others = false;
    if (signOutOthers) {
      try {
        await supabase.auth.signOut({ scope: 'others' });
        await gatewayPost('/auth/revoke-session', auth);
        others = true;
      } catch (err) {
        log.warn('revoke_other_sessions_failed', { err: String(err) });
      }
    }
    return { ok: true, signedOutOthers: others };
  } catch (err) {
    log.error('password_change_failed', { err: String(err) });
    return { ok: false, error: 'server' };
  }
}
