import { Stack } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useTheme } from '@/theme';

export default function AlertsStack() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.surface }, headerTintColor: colors.text, contentStyle: { backgroundColor: colors.bg } }}>
      <Stack.Screen name="index" options={{ title: t('alerts.title') }} />
      <Stack.Screen name="[id]" options={{ title: t('alerts.detailTitle') }} />
    </Stack>
  );
}
