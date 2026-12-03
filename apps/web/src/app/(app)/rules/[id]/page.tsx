import { requirePermission } from '@/lib/auth/session';
import { screenMetadata } from '@/components/common/screen-placeholder';
import { RuleThresholds } from '@/features/configure-rules/rules';

export const generateMetadata = () => screenMetadata('ruleThresholds');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('rules:read');
  const { id } = await params;
  return <RuleThresholds id={id} />;
}
