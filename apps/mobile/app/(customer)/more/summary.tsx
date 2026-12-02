import { router } from 'expo-router';

import { Screen } from '@/components/ui';
import { DailySummaryScreen } from '@/features/summary/DailySummary';

export default function SummaryRoute() {
  return (
    <Screen>
      <DailySummaryScreen onOpenAlert={(id) => router.push(`/alerts/${encodeURIComponent(id)}`)} />
    </Screen>
  );
}
