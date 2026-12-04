import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ModelCanary } from '@/features/admin-ai/models-view';

export const generateMetadata = () => screenMetadata('modelCanary');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('admin:ai');
  const { id } = await params;
  return <ModelCanary id={id} />;
}
