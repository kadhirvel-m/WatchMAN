import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { ChecklistsView } from '@/features/operations/checklists-view';

export const generateMetadata = () => screenMetadata('checklistRuns');

export default async function Page() {
  await requirePermission('events:read');
  return <ChecklistsView />;
}
