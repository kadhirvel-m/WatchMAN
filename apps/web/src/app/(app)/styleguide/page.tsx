import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { requireSession } from '@/lib/auth/session';
import { isMockMode } from '@/lib/env';
import { can } from '@/lib/rbac/check';
import { StyleguideView } from '@/features/styleguide/styleguide-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('styleguide'))('title') };
}

/** Design-system reference. Demo builds (mock mode) and WatchMAN staff only; everyone else gets a 404. */
export default async function Page() {
  const { me } = await requireSession();
  if (!isMockMode && !can(me.permissions, 'admin:overview')) notFound();
  return <StyleguideView />;
}
