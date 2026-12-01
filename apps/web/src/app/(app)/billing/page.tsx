import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { BillingView } from '@/features/billing/billing-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('billing') };
}

export default async function Page() {
  await requirePermission('billing:read');
  return <BillingView />;
}
