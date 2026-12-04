import { screenMetadata } from '@/components/common/screen-placeholder';
import { PublicFrame } from '@/features/auth-shared-kit/frames';
import { VerifyView } from '@/features/auth-shared-public/verify-view';

export const generateMetadata = () => screenMetadata('evidenceVerify');

export default async function Page({ searchParams }: { searchParams: Promise<{ h?: string | string[] }> }) {
  const { h } = await searchParams;
  return (
    <PublicFrame>
      <VerifyView initialHash={typeof h === 'string' ? h.trim() : null} />
    </PublicFrame>
  );
}
