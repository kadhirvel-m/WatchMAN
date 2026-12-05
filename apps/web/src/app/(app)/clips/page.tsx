import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ClipsView } from '@/features/clips/clips-view';

export const generateMetadata = () => screenMetadata('clipLibrary');

export default async function Page() {
  await requirePermission('clips:view');
  return <ClipsView />;
}
