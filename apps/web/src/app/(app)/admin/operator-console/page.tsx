import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { OperatorConsole } from '@/features/admin-support/operator-console';

export const generateMetadata = () => screenMetadata('operatorConsole');

export default async function Page() {
  await requirePermission('admin:support');
  return <OperatorConsole />;
}
