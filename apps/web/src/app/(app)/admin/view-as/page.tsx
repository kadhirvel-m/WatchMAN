import type { Metadata } from 'next';
import { Suspense } from 'react';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { ViewAsAdmin } from '@/features/admin/ops';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('viewAs') };
}

export default async function Page() {
  await requirePermission('admin:impersonate');
  return <Suspense><ViewAsAdmin /></Suspense>;
}
