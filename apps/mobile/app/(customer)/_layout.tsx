import Ionicons from '@expo/vector-icons/Ionicons';
import * as Notifications from 'expo-notifications';
import { router, Tabs } from 'expo-router';
import { useEffect } from 'react';
import { type ColorValue } from 'react-native';
import { useTranslation } from 'react-i18next';

import { getApi } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { useAlertsRealtime } from '@/features/alerts/hooks';
import { alertIdFromNotification, configureNotificationHandler, ensureAndroidChannels, registerForPush } from '@/notifications/push';
import { setReporterUser } from '@/telemetry/errorReporter';
import { useTheme } from '@/theme';

type IconName = keyof typeof Ionicons.glyphMap;
const icon = (name: IconName) =>
  function TabIcon({ color, size }: { color: ColorValue; size: number }) {
    return <Ionicons name={name} color={typeof color === 'string' ? color : undefined} size={size} />;
  };

function useCustomerRuntime() {
  const { me } = useAuth();
  const { t, i18n } = useTranslation();
  useAlertsRealtime(me?.tenant_id);

  useEffect(() => {
    setReporterUser(me?.user_id ?? null);
  }, [me?.user_id]);

  useEffect(() => {
    configureNotificationHandler();
    void ensureAndroidChannels({ critical: t('push.channelCritical'), alerts: t('push.channelAlerts'), general: t('push.channelGeneral') }).then(() =>
      registerForPush(getApi(), i18n.language === 'ta' ? 'ta' : 'en'),
    );
    const open = (data: unknown) => {
      const id = alertIdFromNotification(data);
      if (id) router.push(`/alerts/${encodeURIComponent(id)}`);
    };
    const last = Notifications.getLastNotificationResponse();
    if (last) open(last.notification.request.content.data);
    const sub = Notifications.addNotificationResponseReceivedListener((r) => open(r.notification.request.content.data));
    return () => sub.remove();
    // Registration runs once per sign-in; language changes re-register via settings save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

export default function CustomerLayout() {
  const { t } = useTranslation();
  const { colors } = useTheme();
  useCustomerRuntime();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.textMuted,
        tabBarStyle: { backgroundColor: colors.surface, borderTopColor: colors.border },
        tabBarLabelStyle: { fontSize: 12 },
      }}
    >
      <Tabs.Screen name="alerts" options={{ title: t('tabs.alerts'), tabBarIcon: icon('notifications') }} />
      <Tabs.Screen name="cameras" options={{ title: t('tabs.cameras'), tabBarIcon: icon('videocam'), headerShown: true, headerStyle: { backgroundColor: colors.surface }, headerTintColor: colors.text }} />
      <Tabs.Screen
        name="sos"
        options={{
          title: t('tabs.sos'),
          tabBarIcon: icon('warning'),
          tabBarActiveTintColor: colors.danger,
          tabBarInactiveTintColor: colors.danger,
          tabBarAccessibilityLabel: t('tabs.sosA11y'),
          headerShown: true,
          headerStyle: { backgroundColor: colors.surface },
          headerTintColor: colors.text,
        }}
      />
      <Tabs.Screen name="assistant" options={{ title: t('tabs.assistant'), tabBarIcon: icon('chatbubbles'), headerShown: true, headerStyle: { backgroundColor: colors.surface }, headerTintColor: colors.text }} />
      <Tabs.Screen name="more" options={{ title: t('tabs.more'), tabBarIcon: icon('menu') }} />
    </Tabs>
  );
}
