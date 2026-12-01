import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { IncidentsAdmin } from '@/features/admin/ops';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('incidents') };
}

export default async function Page() {
  await requirePermission('admin:incidents');
  return <IncidentsAdmin />;
}
