import { NextResponse, type NextRequest } from 'next/server';
import { isMockMode } from '@/lib/env';
import { safeNext } from '@/lib/validation/auth';

export const dynamic = 'force-dynamic';

/** Magic-link / OAuth PKCE callback: exchanges the code for a session cookie. */
export async function GET(request: NextRequest) {
  const url = request.nextUrl;
  const next = safeNext(url.searchParams.get('next'));
  const code = url.searchParams.get('code');
  if (isMockMode || !code) return NextResponse.redirect(new URL(code ? next : '/login?error=link', url.origin));
  const { createSupabaseServerClient } = await import('@/lib/supabase/server');
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) return NextResponse.redirect(new URL('/login?error=link', url.origin));
  return NextResponse.redirect(new URL(next, url.origin));
}
