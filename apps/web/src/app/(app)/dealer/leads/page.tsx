import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { DealerLeads } from '@/features/dealer/dealer-views';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('leads') };
}

export default async function Page() {
  await requirePermission('dealer:leads');
  return <DealerLeads />;
}
