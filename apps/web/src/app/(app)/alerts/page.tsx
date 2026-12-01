import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { AlertsView } from '@/features/alerts/alerts-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('alerts') };
}

export default async function Page() {
  await requirePermission('alerts:read');
  return <AlertsView />;
}
