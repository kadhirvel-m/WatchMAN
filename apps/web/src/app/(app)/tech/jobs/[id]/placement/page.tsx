import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PlacementScorer } from '@/features/tech-commissioning/placement-view';

export const generateMetadata = () => screenMetadata('placementScorer');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('tech:checklist');
  const { id } = await params;
  return <PlacementScorer id={id} />;
}
