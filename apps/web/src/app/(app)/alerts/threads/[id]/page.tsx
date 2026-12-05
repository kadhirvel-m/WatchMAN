import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ThreadView } from '@/features/alerts/thread-view';

export const generateMetadata = () => screenMetadata('alertThread');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('alerts:read');
  const { id } = await params;
  return <ThreadView id={id} />;
}
