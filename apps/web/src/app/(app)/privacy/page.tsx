import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { PrivacyView } from '@/features/privacy/privacy-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('privacy') };
}

export default async function Page() {
  await requirePermission('privacy:read');
  return <PrivacyView />;
}
