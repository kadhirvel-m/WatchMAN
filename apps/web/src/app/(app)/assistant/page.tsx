import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { AssistantView } from '@/features/assistant/assistant-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('assistant') };
}

export default async function Page() {
  await requirePermission('assistant:use');
  return <AssistantView />;
}
