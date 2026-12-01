import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { DvrWizard } from '@/features/cameras/dvr-wizard';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('addDvr') };
}

export default async function Page() {
  await requirePermission('cameras:write');
  return <DvrWizard />;
}
