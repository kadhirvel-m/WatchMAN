'use server';
import { cookies } from 'next/headers';
import { z } from 'zod';
import { isMockMode } from '@/lib/env';
import { COOKIES, parseMockSession } from '@/lib/cookies';
import { getAuthContext } from '@/lib/auth/session';
import { gatewayPost } from '@/lib/server/gateway';
import { log } from '@/lib/server/log';

export type ResetResult = { ok: true; signedOutOthers: boolean } | { ok: false; error: 'validation' | 'expired' | 'samePassword' | 'weak' | 'server' };

const schema = z.object({ password: z.string().min(10).max(128) });

/**
 * Sets the new password from a recovery session (supabase:auth.updateUser), then signs out every other
 * session: Supabase `signOut({ scope: 'others' })` plus the gateway's POST /auth/revoke-session so cached
 * gateway sessions and push devices are dropped too.
 */
export async function setNewPassword(input: { password: string }): Promise<ResetResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'validation' };
  if (isMockMode) {
    const s = parseMockSession((await cookies()).get(COOKIES.mockSession)?.value);
    if (parsed.data.password === 'WatchMAN@demo1') return { ok: false, error: 'samePassword' };
    return { ok: true, signedOutOthers: Boolean(s) };
  }
  const auth = await getAuthContext();
  if (!auth) return { ok: false, error: 'expired' };
  try {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({ password: parsed.data.password });
    if (error) {
      const code = (error as { code?: string }).code;
      if (code === 'same_password') return { ok: false, error: 'samePassword' };
      if (code === 'weak_password') return { ok: false, error: 'weak' };
      if (error.status === 401 || error.status === 403) return { ok: false, error: 'expired' };
      return { ok: false, error: 'server' };
    }
    let others = true;
    try {
      await supabase.auth.signOut({ scope: 'others' });
      await gatewayPost('/auth/revoke-session', auth);
    } catch (err) {
      others = false;
      log.warn('revoke_other_sessions_failed', { err: String(err) });
    }
    return { ok: true, signedOutOthers: others };
  } catch (err) {
    log.error('password_update_failed', { err: String(err) });
    return { ok: false, error: 'server' };
  }
}
