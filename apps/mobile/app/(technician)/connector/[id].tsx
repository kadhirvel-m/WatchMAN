import { Redirect, useLocalSearchParams, type Href } from 'expo-router';
import { z } from 'zod';

import { Screen } from '@/components/ui';
import { ConnectorSteps } from '@/features/technician/ConnectorSteps';

const Params = z.object({ id: z.string().regex(/^[0-9A-Za-z-]{1,64}$/) });

export default function ConnectorRoute() {
  const parsed = Params.safeParse(useLocalSearchParams());
  if (!parsed.success) return <Redirect href={'/jobs' as Href} />;
  return (
    <Screen>
      <ConnectorSteps jobId={parsed.data.id} />
    </Screen>
  );
}
