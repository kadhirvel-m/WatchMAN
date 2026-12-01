import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { requirePermission } from '@/lib/auth/session';
import { AuditView } from '@/features/audit/audit-view';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('nav.items'))('auditExplorer') };
}

export default async function Page() {
  await requirePermission('admin:audit');
  return <AuditView admin />;
}
