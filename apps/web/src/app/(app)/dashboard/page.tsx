import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { DashboardView } from '@/features/dashboard/dashboard-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('dashboard') };
}

export default async function Page() {
  await requirePermission('dashboard:view');
  return <DashboardView />;
}
