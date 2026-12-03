import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PermissionMatrixView } from '@/features/org-roles/permission-matrix-view';

export const generateMetadata = () => screenMetadata('permissionMatrix');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('users:read');
  const { id } = await params;
  return <PermissionMatrixView id={id} />;
}
