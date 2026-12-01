import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { ZoneEditorPage } from '@/features/zones/zone-editor';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('zones') };
}

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('zones:read');
  const { id } = await params;
  return <ZoneEditorPage cameraId={id} />;
}
