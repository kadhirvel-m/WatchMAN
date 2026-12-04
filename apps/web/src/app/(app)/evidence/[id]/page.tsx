import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PackDetail } from '@/features/evidence/pack-detail';

export const generateMetadata = () => screenMetadata('evidencePack');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('evidence:read');
  const { id } = await params;
  return <PackDetail id={id} />;
}
