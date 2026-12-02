import { Redirect, useLocalSearchParams } from 'expo-router';
import { z } from 'zod';

import { Screen } from '@/components/ui';
import { AlertDetail } from '@/features/alerts/AlertDetail';

const Params = z.object({ id: z.string().regex(/^[0-9A-Za-z-]{1,64}$/) });

export default function AlertRoute() {
  const parsed = Params.safeParse(useLocalSearchParams());
  if (!parsed.success) return <Redirect href="/alerts" />;
  return (
    <Screen>
      <AlertDetail alertId={parsed.data.id} />
    </Screen>
  );
}
