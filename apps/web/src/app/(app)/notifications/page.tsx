import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { NotificationsView } from '@/features/notifications/notifications-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('notifications') };
}

export default async function Page() {
  await requirePermission('notifications:read');
  return <NotificationsView />;
}
