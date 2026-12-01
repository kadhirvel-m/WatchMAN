import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { RulesView } from '@/features/rules/rules-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('rules') };
}

export default async function Page() {
  await requirePermission('rules:read');
  return <RulesView />;
}
