import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('privacyRegister');

export default function Page() {
  return <ScreenPlaceholder area="org" screen="privacyRegister" />;
}
