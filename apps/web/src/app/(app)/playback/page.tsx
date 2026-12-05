import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { PlaybackView } from '@/features/live/playback-view';

export const generateMetadata = () => screenMetadata('recordedPlayback');

export default async function Page() {
  await requirePermission('clips:view');
  return <PlaybackView />;
}
