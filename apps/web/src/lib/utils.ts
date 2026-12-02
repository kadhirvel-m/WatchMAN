import { pickLocale } from '@/lib/api/json';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

/** Formats integer paise as Indian rupees, e.g. 149900 -> ₹1,499.00 */
export function formatPaise(paise: number, locale = 'en-IN'): string {
  return new Intl.NumberFormat(locale === 'ta' ? 'ta-IN' : 'en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: paise % 100 === 0 ? 0 : 2 }).format(paise / 100);
}

/** Picks the locale from a `{en, ta}` JSON value (or plain string) as stored by the gateway. */
export function localized(value: unknown, locale: string): string {
  return pickLocale(value, locale);
}
