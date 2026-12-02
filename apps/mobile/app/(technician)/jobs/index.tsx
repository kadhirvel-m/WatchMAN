import { router, Stack, type Href } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { Button, Screen } from '@/components/ui';
import { JobsList } from '@/features/technician/JobsList';

export default function JobsRoute() {
  const { t } = useTranslation();
  return (
    <Screen>
      <Stack.Screen
        options={{
          headerRight: () => <Button label={t('settings.title')} variant="ghost" onPress={() => router.push('/settings' as Href)} />,
        }}
      />
      <JobsList onOpen={(id) => router.push(`/jobs/${encodeURIComponent(id)}` as Href)} onOpenQueue={() => router.push('/queue' as Href)} />
    </Screen>
  );
}
