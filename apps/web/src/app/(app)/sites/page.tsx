import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { SitesView } from '@/features/sites/sites-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('sites') };
}

export default async function Page() {
  await requirePermission('sites:read');
  return <SitesView />;
}
