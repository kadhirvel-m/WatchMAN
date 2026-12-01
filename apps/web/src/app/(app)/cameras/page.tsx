import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { CamerasView } from '@/features/cameras/cameras-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('cameras') };
}

export default async function Page() {
  await requirePermission('cameras:read');
  return <CamerasView />;
}
