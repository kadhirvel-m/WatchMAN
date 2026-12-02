import { router, Stack, type Href } from 'expo-router';
import { Pressable, Text } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useQueueItems, useQueueRunner } from '@/technician/queueRuntime';
import { useTheme } from '@/theme';

export default function TechnicianLayout() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  useQueueRunner();
  const pending = useQueueItems().length;
  return (
    <>
      {pending > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('queue.pendingBar', { count: pending })}
          onPress={() => router.push('/queue' as Href)}
          style={{ backgroundColor: colors.surfaceAlt, minHeight: 44, justifyContent: 'center', paddingHorizontal: 16 }}
        >
          <Text style={{ color: colors.text, fontWeight: '600', textAlign: 'center' }}>{t('queue.pendingBar', { count: pending })}</Text>
        </Pressable>
      ) : null}
      <Stack screenOptions={{ headerStyle: { backgroundColor: colors.surface }, headerTintColor: colors.text, contentStyle: { backgroundColor: colors.bg } }}>
        <Stack.Screen name="jobs/index" options={{ title: t('jobs.title') }} />
        <Stack.Screen name="jobs/[id]" options={{ title: t('survey.title') }} />
        <Stack.Screen name="connector/[id]" options={{ title: t('connector.title') }} />
        <Stack.Screen name="guide" options={{ title: t('guide.title') }} />
        <Stack.Screen name="queue" options={{ title: t('queue.title') }} />
        <Stack.Screen name="settings" options={{ title: t('settings.title') }} />
      </Stack>
    </>
  );
}
