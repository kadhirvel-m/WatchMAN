import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { SupportAdmin } from '@/features/admin/ops';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('support') };
}

export default async function Page() {
  await requirePermission('admin:support');
  return <SupportAdmin />;
}
