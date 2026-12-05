import { MESSAGES } from '@/messages';

/** Test helper: a message string by dotted path ("signIn.otp.sendCode"); throws when the key is missing. */
export function tx(path: string, locale: 'en' | 'ta' = 'en'): string {
  const v = path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), MESSAGES[locale]);
  if (typeof v !== 'string') throw new Error(`missing message ${locale}:${path}`);
  return v;
}
