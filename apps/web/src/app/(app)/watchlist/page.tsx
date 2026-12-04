import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { WatchlistView } from '@/features/watchlist/watchlist-view';

export const generateMetadata = () => screenMetadata('faceWatchlist');

export default async function Page() {
  await requirePermission('incidents:read');
  return <WatchlistView />;
}
