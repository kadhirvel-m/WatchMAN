import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { AssistantHistory } from '@/features/assistant/assistant-history';

export const generateMetadata = () => screenMetadata('assistantHistory');

export default async function Page() {
  await requirePermission('assistant:use');
  return <AssistantHistory />;
}
