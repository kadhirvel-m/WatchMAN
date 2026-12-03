import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { FaceEnrolmentView } from '@/features/org-staff/face-view';

export const generateMetadata = () => screenMetadata('faceEnrolment');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('consent:manage');
  const { id } = await params;
  return <FaceEnrolmentView id={id} />;
}
