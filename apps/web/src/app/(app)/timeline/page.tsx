import { ScreenPlaceholder, screenMetadata } from '@/components/common/screen-placeholder';

export const generateMetadata = () => screenMetadata('eventTimeline');

export default function Page() {
  return <ScreenPlaceholder area="monitor" screen="eventTimeline" />;
}
