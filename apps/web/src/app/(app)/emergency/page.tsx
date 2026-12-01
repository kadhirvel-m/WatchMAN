import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { EmergencyPanel } from '@/features/emergency/emergency-panel';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('emergency') };
}

export default async function Page() {
  await requirePermission('emergency:read');
  return <EmergencyPanel scope="tenant" />;
}
