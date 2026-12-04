import { screenMetadata } from '@/components/common/screen-placeholder';
import { PublicFrame } from '@/features/auth-shared-kit/frames';
import { ProofView } from '@/features/auth-shared-public/proof-view';

export const generateMetadata = () => screenMetadata('shipmentProofPublic');

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <PublicFrame width="lg">
      <ProofView token={token} />
    </PublicFrame>
  );
}
