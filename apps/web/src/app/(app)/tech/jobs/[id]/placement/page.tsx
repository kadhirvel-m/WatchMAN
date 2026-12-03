import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('placementScorer');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="placementScorer" />;
}
