import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { IntegrationsView } from '@/features/integrations/integrations-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('integrations') };
}

export default async function Page() {
  await requirePermission('integrations:read');
  return <IntegrationsView />;
}
