'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { isMockMode, publicEnv } from '@/lib/env';
import { COOKIES, SECURE_COOKIE, serializeMockSession } from '@/lib/cookies';
import { magicLinkSchema, passwordLoginSchema, phoneStartSchema, phoneVerifySchema, safeNext } from '@/lib/validation/auth';
import { createLimiter } from '@/lib/server/rate-limit';
import { requiresMfa } from '@/lib/rbac/permissions';
import { log } from '@/lib/server/log';

export type AuthResult = { ok: true; sent?: boolean } | { ok: false; error: 'validation' | 'invalid' | 'locked' | 'rateLimited' | 'server'; retryAfterS?: number };

// P07: 5 failed attempts per account+IP per 15 minutes, 20 sends per IP per hour.
const loginLimiter = createLimiter(5, 15 * 60_000);
const sendLimiter = createLimiter(20, 60 * 60_000);

async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get('cf-connecting-ip') ?? h.get('x-forwarded-for')?.split(',')[0] ?? 'unknown').trim();
}

async function setMockSession(uid: string, aal: 'aal1' | 'aal2') {
  (await cookies()).set(COOKIES.mockSession, serializeMockSession({ uid, aal }), { path: '/', httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, maxAge: 60 * 60 * 8 });
}

async function origin(): Promise<string> {
  if (publicEnv.NEXT_PUBLIC_WM_APP_URL) return publicEnv.NEXT_PUBLIC_WM_APP_URL;
  const h = await headers();
  const proto = h.get('x-forwarded-proto') ?? 'https';
  return `${proto}://${h.get('x-forwarded-host') ?? h.get('host')}`;
}

export async function loginWithPassword(_prev: AuthResult | null, form: FormData): Promise<AuthResult> {
  const parsed = passwordLoginSchema.safeParse({ email: form.get('email'), password: form.get('password') });
  if (!parsed.success) return { ok: false, error: 'validation' };
  const key = `${parsed.data.email}|${await clientIp()}`;
  const gate = loginLimiter.hit(key);
  if (!gate.allowed) {
    log.warn('login_locked', { retry_after_s: gate.retryAfterS });
    return { ok: false, error: 'locked', retryAfterS: gate.retryAfterS };
  }
  const next = safeNext(String(form.get('next') ?? ''));
  let mfa = false;
  if (isMockMode) {
    const { MOCK_PASSWORD } = await import('@/mocks/fixtures');
    const { getMockDb } = await import('@/mocks/handlers');
    const user = getMockDb().users.find((u) => u.email === parsed.data.email);
    if (!user || parsed.data.password !== MOCK_PASSWORD) return { ok: false, error: 'invalid' };
    await setMockSession(user.id, 'aal1');
    mfa = requiresMfa([user.role]);
  } else {
    try {
      const { createSupabaseServerClient } = await import('@/lib/supabase/server');
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase.auth.signInWithPassword(parsed.data);
      if (error) return { ok: false, error: error.status === 429 ? 'rateLimited' : 'invalid' };
      const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      mfa = data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
    } catch (err) {
      log.error('login_backend_error', { err: String(err) });
      return { ok: false, error: 'server' };
    }
  }
  loginLimiter.reset(key);
  redirect(mfa ? `/mfa?next=${encodeURIComponent(next)}` : next);
}

export async function sendMagicLink(_prev: AuthResult | null, form: FormData): Promise<AuthResult> {
  const parsed = magicLinkSchema.safeParse({ email: form.get('email') });
  if (!parsed.success) return { ok: false, error: 'validation' };
  if (!sendLimiter.hit(`magic|${await clientIp()}`).allowed) return { ok: false, error: 'rateLimited' };
  if (!isMockMode) {
    try {
      const { createSupabaseServerClient } = await import('@/lib/supabase/server');
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase.auth.signInWithOtp({ email: parsed.data.email, options: { shouldCreateUser: false, emailRedirectTo: `${await origin()}/auth/callback` } });
      // Do not reveal whether the account exists (enumeration); only surface rate limits.
      if (error?.status === 429) return { ok: false, error: 'rateLimited' };
    } catch (err) {
      log.error('magic_link_backend_error', { err: String(err) });
      return { ok: false, error: 'server' };
    }
  }
  return { ok: true, sent: true };
}

export async function sendPhoneOtp(_prev: AuthResult | null, form: FormData): Promise<AuthResult> {
  const parsed = phoneStartSchema.safeParse({ phone: form.get('phone') });
  if (!parsed.success) return { ok: false, error: 'validation' };
  if (!sendLimiter.hit(`otp|${await clientIp()}`).allowed) return { ok: false, error: 'rateLimited' };
  if (!isMockMode) {
    try {
      const { createSupabaseServerClient } = await import('@/lib/supabase/server');
      const supabase = await createSupabaseServerClient();
      const channel = form.get('channel') === 'whatsapp' ? 'whatsapp' : 'sms';
      const { error } = await supabase.auth.signInWithOtp({ phone: parsed.data.phone, options: { shouldCreateUser: false, channel } });
      if (error?.status === 429) return { ok: false, error: 'rateLimited' };
    } catch (err) {
      log.error('otp_backend_error', { err: String(err) });
      return { ok: false, error: 'server' };
    }
  }
  return { ok: true, sent: true };
}

export async function verifyPhoneOtp(_prev: AuthResult | null, form: FormData): Promise<AuthResult> {
  const parsed = phoneVerifySchema.safeParse({ phone: form.get('phone'), token: form.get('token') });
  if (!parsed.success) return { ok: false, error: 'validation' };
  const key = `otp-verify|${parsed.data.phone}|${await clientIp()}`;
  const gate = loginLimiter.hit(key);
  if (!gate.allowed) return { ok: false, error: 'locked', retryAfterS: gate.retryAfterS };
  const next = safeNext(String(form.get('next') ?? ''));
  let mfa = false;
  if (isMockMode) {
    const { MOCK_OTP } = await import('@/mocks/fixtures');
    const { getMockDb } = await import('@/mocks/handlers');
    const user = getMockDb().users.find((u) => u.phone === parsed.data.phone);
    if (!user || parsed.data.token !== MOCK_OTP) return { ok: false, error: 'invalid' };
    await setMockSession(user.id, 'aal1');
    mfa = requiresMfa([user.role]);
  } else {
    try {
      const { createSupabaseServerClient } = await import('@/lib/supabase/server');
      const supabase = await createSupabaseServerClient();
      const { error } = await supabase.auth.verifyOtp({ phone: parsed.data.phone, token: parsed.data.token, type: 'sms' });
      if (error) return { ok: false, error: 'invalid' };
      const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      mfa = data?.nextLevel === 'aal2' && data.currentLevel !== 'aal2';
    } catch (err) {
      log.error('otp_verify_backend_error', { err: String(err) });
      return { ok: false, error: 'server' };
    }
  }
  loginLimiter.reset(key);
  redirect(mfa ? `/mfa?next=${encodeURIComponent(next)}` : next);
}
