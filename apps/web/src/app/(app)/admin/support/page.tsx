import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { SupportDesk } from '@/features/admin-support/support-desk';

export const generateMetadata = () => screenMetadata('supportDesk');

export default async function Page() {
  await requirePermission('admin:support');
  return <SupportDesk />;
}
