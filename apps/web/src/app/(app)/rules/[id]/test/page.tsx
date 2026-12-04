import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RuleTest } from '@/features/configure-rules/rule-lab';

export const generateMetadata = () => screenMetadata('ruleTest');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('rules:write');
  const { id } = await params;
  return <RuleTest id={id} />;
}
