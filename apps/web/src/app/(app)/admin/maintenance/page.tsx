import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { MaintenanceAdmin } from '@/features/admin/ops';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('maintenance') };
}

export default async function Page() {
  await requirePermission('admin:maintenance');
  return <MaintenanceAdmin />;
}
