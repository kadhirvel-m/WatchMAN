import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { EventsView } from '@/features/events/events-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('events') };
}

export default async function Page() {
  await requirePermission('events:read');
  return <EventsView />;
}
