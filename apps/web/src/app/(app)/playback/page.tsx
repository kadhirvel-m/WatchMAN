import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('recordedPlayback');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="recordedPlayback" />;
}
