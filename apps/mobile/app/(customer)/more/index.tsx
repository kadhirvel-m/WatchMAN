import { router, type Href } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useAuth } from '@/auth/AuthProvider';
import { hasPermission } from '@/auth/roles';
import { Button, Screen } from '@/components/ui';
import { spacing } from '@/theme';

export default function MoreRoute() {
  const { t } = useTranslation();
  const { me } = useAuth();
  const canEmergency = hasPermission(me, 'emergency:mute') || hasPermission(me, 'emergency:pause') || hasPermission(me, 'emergency:lockdown');
  const items: { label: string; href: Href }[] = [
    { label: t('health.title'), href: '/more/health' as Href },
    { label: t('summary.screenTitle'), href: '/more/summary' as Href },
    ...(canEmergency ? [{ label: t('emergency.title'), href: '/more/emergency' as Href }] : []),
    { label: t('settings.title'), href: '/more/settings' as Href },
  ];
  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.body}>
        {items.map((i) => (
          <Button key={i.label} label={i.label} variant="secondary" onPress={() => router.push(i.href)} />
        ))}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({ body: { padding: spacing.lg, gap: spacing.sm } });
