import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('firstRunWizard');

export default function Page() {
  return <ScreenPlaceholder area="auth-shared" screen="firstRunWizard" />;
}
