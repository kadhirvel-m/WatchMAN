import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { FootfallView } from '@/features/insights/footfall-view';

export const generateMetadata = () => screenMetadata('footfall');

export default async function Page() {
  await requirePermission('reports:read');
  return <FootfallView />;
}
