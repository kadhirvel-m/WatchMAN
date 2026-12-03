import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('cameraRules');

export default function Page() {
  return <ScreenPlaceholder area="configure" screen="cameraRules" />;
}
