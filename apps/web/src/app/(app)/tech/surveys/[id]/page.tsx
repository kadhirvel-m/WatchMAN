import { screenMetadata } from '@/components/common/screen-placeholder';
import { requirePermission } from '@/lib/auth/session';
import { SiteSurveyView } from '@/features/tech-survey/survey-view';

export const generateMetadata = () => screenMetadata('siteSurvey');

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission('tech:surveys');
  const { id } = await params;
  return <SiteSurveyView id={id} />;
}
