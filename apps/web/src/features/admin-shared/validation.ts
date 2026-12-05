/** zod helpers shared by the super-admin forms. Error messages are i18n keys resolved by the form. */
import { z } from 'zod';

export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$/;
export const PHONE_RE = /^(?:\+91)?[6-9][0-9]{9}$/;

export const optionalGstin = z
  .string()
  .trim()
  .transform((v) => v.toUpperCase())
  .refine((v) => v === '' || GSTIN_RE.test(v), 'gstin');

export const optionalEmail = z
  .string()
  .trim()
  .refine((v) => v === '' || z.string().email().safeParse(v).success, 'email');

export const optionalPhone = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ''))
  .refine((v) => v === '' || PHONE_RE.test(v), 'phone');

/** "Coimbatore Gold Palace" → "coimbatore-gold-palace". */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

/** GSTIN state code (first two digits), e.g. 33 = Tamil Nadu. */
export const stateFromGstin = (gstin: string) => (GSTIN_RE.test(gstin) ? gstin.slice(0, 2) : '');

export const toE164 = (phone: string) => (phone ? (phone.startsWith('+91') ? phone : `+91${phone}`) : '');
