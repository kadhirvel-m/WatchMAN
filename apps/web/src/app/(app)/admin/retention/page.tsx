import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('retentionPolicies');

export default function Page() {
  return <ScreenPlaceholder area="admin" screen="retentionPolicies" />;
}
