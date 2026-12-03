import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('privacySignage');

export default function Page() {
  return <ScreenPlaceholder area="org" screen="privacySignage" />;
}
