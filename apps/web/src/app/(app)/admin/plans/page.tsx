import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { PlansAdmin } from '@/features/admin/business';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('plans') };
}

export default async function Page() {
  await requirePermission('admin:plans');
  return <PlansAdmin />;
}
