import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { UserDetailView } from '@/features/org-users/user-detail-view';

export const generateMetadata = () => screenMetadata('userDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('users:read');
  const { id } = await params;
  return <UserDetailView id={id} />;
}
