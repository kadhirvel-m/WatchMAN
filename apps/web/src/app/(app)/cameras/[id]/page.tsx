import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { CameraDetail } from '@/features/cameras/camera-detail';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('cameras') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('cameras:read');
  const { id } = await params;
  return <CameraDetail id={id} />;
}
