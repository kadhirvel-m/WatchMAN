import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useTheme } from '@/theme';

export default function MoreStack() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.surface }, headerTintColor: colors.text, contentStyle: { backgroundColor: colors.bg } }}>
      <Stack.Screen name="index" options={{ title: t('tabs.more') }} />
      <Stack.Screen name="health" options={{ title: t('health.title') }} />
      <Stack.Screen name="summary" options={{ title: t('summary.screenTitle') }} />
      <Stack.Screen name="emergency" options={{ title: t('emergency.title') }} />
      <Stack.Screen name="settings" options={{ title: t('settings.title') }} />
    </Stack>
  );
}
