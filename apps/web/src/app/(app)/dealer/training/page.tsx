import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('dealerTraining');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="dealerTraining" />;
}
