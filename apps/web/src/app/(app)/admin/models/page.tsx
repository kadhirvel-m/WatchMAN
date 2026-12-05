import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ModelsView } from '@/features/admin-ai/models-view';

export const generateMetadata = () => screenMetadata('modelRegistry');

export default async function Page() {
  await requirePermission('admin:ai');
  return <ModelsView />;
}
