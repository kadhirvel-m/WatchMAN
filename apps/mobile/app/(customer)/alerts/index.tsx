import { router } from 'expo-router';
import { useCallback } from 'react';

import { Screen } from '@/components/ui';
import { AlertsInbox } from '@/features/alerts/AlertsInbox';

export default function AlertsRoute() {
  const open = useCallback((id: string) => router.push(`/alerts/${encodeURIComponent(id)}`), []);
  return (
    <Screen>
      <AlertsInbox onOpen={open} />
    </Screen>
  );
}
