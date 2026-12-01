import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { SurveyDetail } from '@/features/tech/tech-views';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('surveys') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('tech:surveys');
  const { id } = await params;
  return <SurveyDetail id={id} />;
}
