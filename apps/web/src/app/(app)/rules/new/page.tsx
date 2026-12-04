import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { PromptRule } from '@/features/configure-rules/rule-lab';

export const generateMetadata = () => screenMetadata('rulePrompt');

export default async function Page() {
  await requirePermission('rules:write');
  return <PromptRule />;
}
