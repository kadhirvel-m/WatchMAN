import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { OnboardingView } from '@/features/admin-onboarding/onboarding-view';

export const generateMetadata = () => screenMetadata('onboardingPipeline');

export default async function Page() {
  await requirePermission('admin:tenants');
  return <OnboardingView />;
}
