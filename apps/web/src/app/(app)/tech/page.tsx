import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { SurveysList } from '@/features/tech/tech-views';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('surveys') };
}

export default async function Page() {
  await requirePermission('tech:surveys');
  return <SurveysList />;
}
