import { Suspense } from 'react';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ViewAsView } from '@/features/admin-support/view-as-view';

export const generateMetadata = () => screenMetadata('viewAs');

export default async function Page() {
  await requirePermission('admin:impersonate');
  return <Suspense><ViewAsView /></Suspense>;
}
