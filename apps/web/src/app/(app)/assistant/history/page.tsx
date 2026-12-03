import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('assistantHistory');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="assistantHistory" />;
}
