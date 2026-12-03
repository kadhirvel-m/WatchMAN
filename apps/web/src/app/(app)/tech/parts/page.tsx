import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { TechParts } from '@/features/tech-parts/parts-view';

export const generateMetadata = () => screenMetadata('techParts');

export default async function Page() {
  await requirePermission('tech:surveys');
  return <TechParts />;
}
