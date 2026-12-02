import { Redirect, router, useLocalSearchParams, type Href } from 'expo-router';
import { z } from 'zod';

import { Screen } from '@/components/ui';
import { SurveyForm } from '@/features/technician/SurveyForm';

const Params = z.object({ id: z.string().regex(/^[0-9A-Za-z-]{1,64}$/) });

export default function SurveyRoute() {
  const parsed = Params.safeParse(useLocalSearchParams());
  if (!parsed.success) return <Redirect href={'/jobs' as Href} />;
  const id = parsed.data.id;
  return (
    <Screen>
      <SurveyForm
        jobId={id}
        onSubmitted={() => router.replace('/queue' as Href)}
        onOpenGuide={() => router.push('/guide' as Href)}
        onOpenConnector={() => router.push(`/connector/${encodeURIComponent(id)}` as Href)}
      />
    </Screen>
  );
}
