import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { Providers } from '@/components/common/providers';
import { SwRegister } from '@/components/common/sw-register';
import localFont from 'next/font/local';
import './globals.css';

// Self-hosted variable fonts (SIL OFL 1.1, see ./fonts/OFL-*.txt): no third-party requests, CSP stays 'self'.
const inter = localFont({ src: './fonts/inter-latin-wght-normal.woff2', variable: '--font-inter', weight: '100 900', display: 'swap' });
const interExt = localFont({ src: './fonts/inter-latin-ext-wght-normal.woff2', variable: '--font-inter-ext', weight: '100 900', display: 'swap', preload: false });
const tamil = localFont({ src: './fonts/noto-sans-tamil-tamil-wght-normal.woff2', variable: '--font-tamil', weight: '100 900', display: 'swap', preload: false });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('meta');
  return {
    title: { default: 'WatchMAN', template: '%s · WatchMAN' },
    description: t('description'),
    applicationName: 'WatchMAN',
    manifest: '/manifest.webmanifest',
    icons: { icon: '/icons/icon.svg', apple: '/icons/icon-192.png' },
    appleWebApp: { capable: true, title: 'WatchMAN', statusBarStyle: 'default' },
    robots: { index: false, follow: false },
    formatDetection: { telephone: false },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#0f766e' },
    { media: '(prefers-color-scheme: dark)', color: '#080b0d' },
  ],
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html lang={locale} className={`${inter.variable} ${interExt.variable} ${tamil.variable}`} suppressHydrationWarning>
      <body>
        <NextIntlClientProvider>
          <Providers nonce={nonce}>
            {children}
            <SwRegister />
          </Providers>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
