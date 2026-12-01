import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { TenantsAdmin } from '@/features/admin/business';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('tenants') };
}

export default async function Page() {
  await requirePermission('admin:tenants');
  return <TenantsAdmin />;
}
