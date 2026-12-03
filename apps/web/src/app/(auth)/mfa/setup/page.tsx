import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('mfaSetup');

export default function Page() {
  return <ScreenPlaceholder area="auth-shared" screen="mfaSetup" />;
}
