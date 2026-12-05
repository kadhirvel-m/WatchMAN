'use server';
import { cookies } from 'next/headers';
import { randomBytes } from 'node:crypto';
import { isMockMode } from '@/lib/env';
import { COOKIES, SECURE_COOKIE, parseMockSession, serializeMockSession } from '@/lib/cookies';
import { mfaVerifySchema } from '@/lib/validation/auth';
import { createLimiter } from '@/lib/server/rate-limit';
import { log } from '@/lib/server/log';

export type ConfirmEnrollResult =
  | { ok: true; recoveryCodes: string[] | null }
  | { ok: false; error: 'validation' | 'invalid' | 'locked' | 'session' | 'server' };

const confirmLimiter = createLimiter(5, 10 * 60_000);

/** Ten single-use recovery codes, xxxx-xxxx (Crockford-ish alphabet, no 0/O/1/I). */
function recoveryCodes(): string[] {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 10 }, () => {
    const b = randomBytes(8);
    const s = Array.from(b, (x) => alphabet[x % alphabet.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  });
}

/**
 * Verifies the first code from a freshly enrolled authenticator (supabase:auth.mfa.challengeAndVerify),
 * which raises the session to aal2. Unlike verifyTotp it does not redirect: the page shows recovery codes
 * once and the user confirms they saved them before continuing.
 */
export async function confirmEnrollment(input: { factorId: string; code: string }): Promise<ConfirmEnrollResult> {
  const parsed = mfaVerifySchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'validation' };
  const store = await cookies();
  if (isMockMode) {
    const s = parseMockSession(store.get(COOKIES.mockSession)?.value);
    if (!s) return { ok: false, error: 'session' };
    if (!confirmLimiter.hit(s.uid).allowed) return { ok: false, error: 'locked' };
    const { MOCK_OTP } = await import('@/mocks/fixtures');
    if (parsed.data.code !== MOCK_OTP) return { ok: false, error: 'invalid' };
    store.set(COOKIES.mockSession, serializeMockSession({ uid: s.uid, aal: 'aal2' }), { path: '/', httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, maxAge: 60 * 60 * 8 });
    confirmLimiter.reset(s.uid);
    return { ok: true, recoveryCodes: recoveryCodes() };
  }
  try {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    const { data: user } = await supabase.auth.getUser();
    if (!user.user) return { ok: false, error: 'session' };
    if (!confirmLimiter.hit(user.user.id).allowed) return { ok: false, error: 'locked' };
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: parsed.data.factorId, code: parsed.data.code });
    if (error) return { ok: false, error: 'invalid' };
    confirmLimiter.reset(user.user.id);
    // Recovery codes need a backend store (not in contracts/openapi.yaml yet); support resets factors meanwhile.
    return { ok: true, recoveryCodes: null };
  } catch (err) {
    log.error('mfa_confirm_failed', { err: String(err) });
    return { ok: false, error: 'server' };
  }
}
