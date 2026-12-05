import { getRequestConfig } from 'next-intl/server';
import { cookies, headers } from 'next/headers';
import { COOKIES } from '@/lib/cookies';
import { messagesFor } from '@/messages';
import { isLocale, negotiateLocale, TIME_ZONE, type AppLocale } from './config';

export default getRequestConfig(async () => {
  const store = await cookies();
  const fromCookie = store.get(COOKIES.locale)?.value;
  const locale: AppLocale = isLocale(fromCookie) ? fromCookie : negotiateLocale((await headers()).get('accept-language'));
  return {
    locale,
    timeZone: TIME_ZONE,
    messages: messagesFor(locale),
    formats: {
      dateTime: {
        short: { dateStyle: 'medium', timeStyle: 'short' },
        time: { hour: '2-digit', minute: '2-digit' },
        date: { dateStyle: 'medium' },
      },
    },
  };
});
