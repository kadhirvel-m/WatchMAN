import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { InstallChecklist } from '@/features/tech-checklist/checklist-view';

export const generateMetadata = () => screenMetadata('installChecklist');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('tech:checklist');
  const { id } = await params;
  return <InstallChecklist id={id} />;
}
