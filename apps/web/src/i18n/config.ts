export const LOCALES = ['en', 'ta'] as const;
export type AppLocale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = 'en';
/** P14: store UTC, display Asia/Kolkata. */
export const TIME_ZONE = 'Asia/Kolkata';

export function isLocale(v: string | undefined | null): v is AppLocale {
  return !!v && (LOCALES as readonly string[]).includes(v);
}

/** Picks the best supported locale from an Accept-Language header. */
export function negotiateLocale(acceptLanguage: string | null | undefined): AppLocale {
  if (!acceptLanguage) return DEFAULT_LOCALE;
  const prefs = acceptLanguage
    .split(',')
    .map((part) => {
      const [tag, q] = part.trim().split(';q=');
      return { tag: (tag ?? '').toLowerCase().split('-')[0], q: q ? Number(q) : 1 };
    })
    .sort((a, b) => b.q - a.q);
  return (prefs.find((p) => isLocale(p.tag))?.tag as AppLocale | undefined) ?? DEFAULT_LOCALE;
}
