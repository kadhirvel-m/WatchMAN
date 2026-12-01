'use server';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { isMockMode } from '@/lib/env';
import { COOKIES, SECURE_COOKIE, parseMockSession, serializeMockSession } from '@/lib/cookies';
import { mfaVerifySchema, safeNext } from '@/lib/validation/auth';
import { createLimiter } from '@/lib/server/rate-limit';

export type MfaResult = { ok: false; error: 'validation' | 'invalid' | 'locked' | 'session' | 'server' } | null;
export type EnrollResult = { ok: true; factorId: string; qr: string; secret: string } | { ok: false; error: 'server' | 'session' };

const mfaLimiter = createLimiter(5, 10 * 60_000);

export async function enrollTotp(): Promise<EnrollResult> {
  if (isMockMode) return { ok: true, factorId: 'mock-factor', qr: '', secret: 'JBSWY3DPEHPK3PXP' };
  const { createSupabaseServerClient } = await import('@/lib/supabase/server');
  const supabase = await createSupabaseServerClient();
  const { data: user } = await supabase.auth.getUser();
  if (!user.user) return { ok: false, error: 'session' };
  // Remove stale unverified factors so enrolment can be retried.
  const { data: factors } = await supabase.auth.mfa.listFactors();
  for (const f of factors?.all ?? []) if (f.status === 'unverified') await supabase.auth.mfa.unenroll({ factorId: f.id });
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `WatchMAN ${new Date().toISOString().slice(0, 10)}` });
  if (error || !data) return { ok: false, error: 'server' };
  return { ok: true, factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

export async function verifyTotp(_prev: MfaResult, form: FormData): Promise<MfaResult> {
  const parsed = mfaVerifySchema.safeParse({ factorId: form.get('factorId'), code: form.get('code') });
  if (!parsed.success) return { ok: false, error: 'validation' };
  const next = safeNext(String(form.get('next') ?? '/'));
  const store = await cookies();
  if (isMockMode) {
    const s = parseMockSession(store.get(COOKIES.mockSession)?.value);
    if (!s) return { ok: false, error: 'session' };
    if (!mfaLimiter.hit(s.uid).allowed) return { ok: false, error: 'locked' };
    const { MOCK_OTP } = await import('@/mocks/fixtures');
    if (parsed.data.code !== MOCK_OTP) return { ok: false, error: 'invalid' };
    store.set(COOKIES.mockSession, serializeMockSession({ uid: s.uid, aal: 'aal2' }), { path: '/', httpOnly: true, sameSite: 'lax', secure: SECURE_COOKIE, maxAge: 60 * 60 * 8 });
    mfaLimiter.reset(s.uid);
    redirect(next);
  }
  const { createSupabaseServerClient } = await import('@/lib/supabase/server');
  const supabase = await createSupabaseServerClient();
  const { data: user } = await supabase.auth.getUser();
  if (!user.user) return { ok: false, error: 'session' };
  if (!mfaLimiter.hit(user.user.id).allowed) return { ok: false, error: 'locked' };
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: parsed.data.factorId, code: parsed.data.code });
  if (error) return { ok: false, error: 'invalid' };
  mfaLimiter.reset(user.user.id);
  redirect(next);
}
