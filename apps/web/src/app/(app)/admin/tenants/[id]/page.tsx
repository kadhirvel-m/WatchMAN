import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('customer360');

export default function Page() {
  return <ScreenPlaceholder area="admin" screen="customer360" />;
}
