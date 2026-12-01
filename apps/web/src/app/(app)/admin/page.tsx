import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { AdminOverview } from '@/features/admin/overview';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('adminOverview') };
}

export default async function Page() {
  await requirePermission('admin:overview');
  return <AdminOverview />;
}
