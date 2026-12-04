import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';
import { staticSecurityHeaders } from './src/lib/security/headers';
import { PUBLIC_LINK_REDIRECTS } from './src/lib/security/public-links';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  reactStrictMode: true,
  typedRoutes: false,
  // The monorepo root holds other apps; pin tracing to this app.
  outputFileTracingRoot: import.meta.dirname,
  turbopack: { root: import.meta.dirname },
  // Short links the gateway puts in WhatsApp / SMS / PDFs (WM_PUBLIC_BASE_URL is this app's origin).
  async redirects() {
    return PUBLIC_LINK_REDIRECTS.map((r) => ({ ...r, permanent: false }));
  },
  async headers() {
    return [
      { source: '/:path*', headers: staticSecurityHeaders() },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
};

export default withNextIntl(nextConfig);
