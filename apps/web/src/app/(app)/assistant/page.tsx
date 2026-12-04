import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AssistantView } from '@/features/assistant/assistant-view';

export const generateMetadata = () => screenMetadata('assistant');

export default async function Page() {
  await requirePermission('assistant:use');
  return <AssistantView />;
}
