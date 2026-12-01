import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { DealerOnboard } from '@/features/dealer/dealer-views';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('onboard') };
}

export default async function Page() {
  await requirePermission('dealer:onboard');
  return <DealerOnboard />;
}
