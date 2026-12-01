import { z } from 'zod';

/** Normalises Indian mobile numbers to E.164 (+91XXXXXXXXXX). Returns null when invalid. */
export function normaliseIndianPhone(input: string): string | null {
  const digits = input.replace(/[\s()-]/g, '');
  const m = /^(?:\+?91|0)?([6-9]\d{9})$/.exec(digits);
  return m ? `+91${m[1]}` : null;
}

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email('email'));
export const passwordLoginSchema = z.object({
  email: emailSchema,
  password: z.string().min(8, 'passwordMin').max(128, 'passwordMax'),
});
export const magicLinkSchema = z.object({ email: emailSchema });
export const phoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const n = normaliseIndianPhone(v);
    if (!n) {
      ctx.addIssue({ code: 'custom', message: 'phone' });
      return z.NEVER;
    }
    return n;
  });
export const phoneStartSchema = z.object({ phone: phoneSchema });
export const otpSchema = z.string().trim().regex(/^\d{6}$/, 'otp');
export const phoneVerifySchema = z.object({ phone: phoneSchema, token: otpSchema });
export const mfaVerifySchema = z.object({ factorId: z.string().min(1).max(64), code: otpSchema });

/** Prevents open redirects: only same-origin absolute paths are allowed. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || /[\r\n]/.test(next)) return '/';
  if (next.startsWith('/login') || next.startsWith('/mfa') || next.startsWith('/auth')) return '/';
  return next;
}
