'use server';
import { cookies } from 'next/headers';
import { COOKIES, SECURE_COOKIE } from '@/lib/cookies';
import { isLocale } from './config';

export async function setLocale(locale: string): Promise<void> {
  if (!isLocale(locale)) return;
  (await cookies()).set(COOKIES.locale, locale, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', secure: SECURE_COOKIE });
}
