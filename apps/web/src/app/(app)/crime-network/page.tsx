import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('crimeNetwork');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="crimeNetwork" />;
}
