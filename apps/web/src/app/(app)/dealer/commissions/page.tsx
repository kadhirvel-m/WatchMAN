import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { DealerCommissions } from '@/features/dealer/dealer-views';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('commissions') };
}

export default async function Page() {
  await requirePermission('dealer:commissions');
  return <DealerCommissions />;
}
