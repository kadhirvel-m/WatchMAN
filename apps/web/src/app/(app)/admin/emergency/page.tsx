import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { EmergencyPanel } from '@/features/emergency/emergency-panel';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('globalEmergency') };
}

export default async function Page() {
  await requirePermission('admin:emergency');
  return <EmergencyPanel scope="global" />;
}
