import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { SiteDetail } from '@/features/sites/site-detail';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('sites') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('sites:read');
  const { id } = await params;
  return <SiteDetail id={id} />;
}
