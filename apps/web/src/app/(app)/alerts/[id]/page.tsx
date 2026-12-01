import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { AlertDetail } from '@/features/alerts/alert-detail';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('alerts') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('alerts:read');
  const { id } = await params;
  return <AlertDetail id={id} />;
}
