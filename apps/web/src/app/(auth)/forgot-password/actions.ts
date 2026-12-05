'use server';
import { headers } from 'next/headers';
import { isMockMode, publicEnv } from '@/lib/env';
import { emailSchema } from '@/lib/validation/auth';
import { createLimiter } from '@/lib/server/rate-limit';
import { log } from '@/lib/server/log';

export type ForgotResult = { ok: true } | { ok: false; error: 'validation' | 'rateLimited' | 'server' };

// 5 recovery emails per IP per hour; Supabase Auth enforces its own per-address limit too.
const limiter = createLimiter(5, 60 * 60_000);

async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get('cf-connecting-ip') ?? h.get('x-forwarded-for')?.split(',')[0] ?? 'unknown').trim();
}

async function origin(): Promise<string> {
  if (publicEnv.NEXT_PUBLIC_WM_APP_URL) return publicEnv.NEXT_PUBLIC_WM_APP_URL;
  const h = await headers();
  return `${h.get('x-forwarded-proto') ?? 'https'}://${h.get('x-forwarded-host') ?? h.get('host')}`;
}

/**
 * supabase:auth.resetPasswordForEmail. Always answers the same way whether or not the address has an
 * account (no enumeration); only rate limits and outages are surfaced.
 */
export async function requestPasswordReset(email: string): Promise<ForgotResult> {
  const parsed = emailSchema.safeParse(email);
  if (!parsed.success) return { ok: false, error: 'validation' };
  if (!limiter.hit(`reset|${await clientIp()}`).allowed) return { ok: false, error: 'rateLimited' };
  if (isMockMode) return { ok: true };
  try {
    const { createSupabaseServerClient } = await import('@/lib/supabase/server');
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resetPasswordForEmail(parsed.data, { redirectTo: `${await origin()}/auth/callback?next=%2Freset-password` });
    if (error?.status === 429) return { ok: false, error: 'rateLimited' };
    return { ok: true };
  } catch (err) {
    log.error('password_reset_request_failed', { err: String(err) });
    return { ok: false, error: 'server' };
  }
}
