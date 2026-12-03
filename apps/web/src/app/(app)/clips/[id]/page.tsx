import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ClipDetail } from '@/features/clips/clip-detail';

export const generateMetadata = () => screenMetadata('clipDetail');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('clips:view');
  const { id } = await params;
  return <ClipDetail id={id} />;
}
