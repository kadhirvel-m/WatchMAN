import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'WatchMAN Control Panel',
    short_name: 'WatchMAN',
    description: 'AI video intelligence for jewellery shops and logistics — alerts, cameras, reports.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    background_color: '#0c1114',
    theme_color: '#0f766e',
    lang: 'en',
    categories: ['business', 'security', 'productivity'],
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
      { src: '/icons/icon.svg', sizes: 'any', type: 'image/svg+xml' },
    ],
    shortcuts: [
      { name: 'Alerts', url: '/alerts' },
      { name: 'Cameras', url: '/cameras' },
    ],
  };
}
