import { screenMetadata } from '@/components/common/screen-placeholder';
import { PublicFrame } from '@/features/auth-shared-kit/frames';
import { ShareView } from '@/features/auth-shared-public/share-view';

export const generateMetadata = () => screenMetadata('liveShareViewer');

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <PublicFrame width="lg">
      <ShareView token={token} />
    </PublicFrame>
  );
}
