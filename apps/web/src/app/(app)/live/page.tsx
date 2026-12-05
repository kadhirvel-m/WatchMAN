import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { LiveView } from '@/features/live/live-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('liveWall') };
}

export default async function Page() {
  await requirePermission('cameras:live');
  return <LiveView />;
}
