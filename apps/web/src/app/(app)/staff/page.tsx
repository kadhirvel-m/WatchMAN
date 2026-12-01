import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { StaffView } from '@/features/staff/staff-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('staff') };
}

export default async function Page() {
  await requirePermission('staff:read');
  return <StaffView />;
}
