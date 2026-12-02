import { Screen } from '@/components/ui';
import { SettingsScreen } from '@/features/settings/SettingsScreen';

export default function TechSettingsRoute() {
  return (
    <Screen>
      <SettingsScreen showNotificationPrefs={false} />
    </Screen>
  );
}
