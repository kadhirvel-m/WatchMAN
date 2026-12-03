import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('techParts');

export default function Page() {
  return <ScreenPlaceholder area="dealer-tech" screen="techParts" />;
}
