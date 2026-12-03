import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('liveShares');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="liveShares" />;
}
