/**
 * Bottom tab bars. Customer: Home · Alerts (open-count badge) · Live · SOS (always red,
 * centre) · More. Technician: Jobs · Sync (queue badge) · Profile. Labels always visible,
 * 56 dp targets, selected state announced.
 */
import type { BottomTabBarProps } from 'expo-router/build/layouts/Tabs';
import { Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';

import { useAlerts } from '@/data/queries';
import { Icon, I, type LucideIcon } from '@/ds/icons';
import { haptic } from '@/ds/motion';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { useQueueItems } from '@/technician/queueRuntime';

type Item = { name: string; label: string; icon: LucideIcon; badge?: number; danger?: boolean };

function Bar({ state, emitter, navigateToTab, items }: BottomTabBarProps & { items: Item[] }) {
  const { c, compact } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      accessibilityRole="tablist"
      style={{ flexDirection: 'row', backgroundColor: c.surface, borderTopWidth: 1, borderTopColor: c.border, paddingBottom: Math.max(insets.bottom, 6), paddingTop: 6, paddingHorizontal: 4 }}
    >
      {state.routes.map((route, index) => {
        const item = items.find((i) => i.name === route.name);
        if (!item) return null;
        const focused = index === state.index;
        const onPress = () => {
          haptic.tap();
          const e = emitter.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
          if (!focused && !e.defaultPrevented) navigateToTab(route.key);
        };
        if (item.danger) {
          return (
            <Pressable
              key={route.key}
              onPress={onPress}
              testID={`tab-${route.name}`}
              accessibilityRole="tab"
              accessibilityState={{ selected: focused }}
              accessibilityLabel={item.label}
              style={{ flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 52 }}
            >
              <View style={{ width: compact ? 50 : 56, height: 34, borderRadius: 17, backgroundColor: c.destructive, alignItems: 'center', justifyContent: 'center', borderWidth: focused ? 2 : 0, borderColor: c.foreground }}>
                <Icon as={item.icon} size={18} color={c.destructiveForeground} strokeWidth={2.4} />
              </View>
              <Text variant="caption" weight="700" tone="danger" style={{ fontSize: 11, marginTop: 2 }} numberOfLines={1}>{item.label}</Text>
            </Pressable>
          );
        }
        return (
          <Pressable
            key={route.key}
            onPress={onPress}
            testID={`tab-${route.name}`}
            accessibilityRole="tab"
            accessibilityState={{ selected: focused }}
            accessibilityLabel={item.badge ? `${item.label}, ${item.badge}` : item.label}
            style={{ flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 52, gap: 3 }}
          >
            <View style={{ paddingHorizontal: 14, paddingVertical: 4, borderRadius: 14, backgroundColor: focused ? c.accent : 'transparent' }}>
              <Icon as={item.icon} size={20} color={focused ? c.primary : c.faint} strokeWidth={focused ? 2.3 : 2} />
              {item.badge ? (
                <View style={{ position: 'absolute', top: -2, right: 4, minWidth: 18, height: 18, paddingHorizontal: 4, borderRadius: 9, backgroundColor: c.destructive, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: c.surface }}>
                  <Text variant="caption" weight="700" color={c.destructiveForeground} style={{ fontSize: 10, lineHeight: 12 }}>{item.badge > 99 ? '99+' : item.badge}</Text>
                </View>
              ) : null}
            </View>
            <Text variant="caption" weight={focused ? '600' : '500'} tone={focused ? 'primary' : 'faint'} style={{ fontSize: 11 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
              {item.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function CustomerTabBar(p: BottomTabBarProps) {
  const { t } = useTranslation();
  const open = useAlerts({ status: 'open' }).data?.items.length ?? 0;
  const items: Item[] = [
    { name: 'home', label: t('tabs.home'), icon: I.House },
    { name: 'alerts', label: t('tabs.alerts'), icon: I.Bell, badge: open },
    { name: 'live', label: t('tabs.live'), icon: I.Video },
    { name: 'sos', label: t('tabs.sos'), icon: I.ShieldAlert, danger: true },
    { name: 'more', label: t('tabs.more'), icon: I.Menu, badge: 0 },
  ];
  return <Bar {...p} items={items} />;
}

export function TechTabBar(p: BottomTabBarProps) {
  const { t } = useTranslation();
  const pending = useQueueItems().length;
  const items: Item[] = [
    { name: 'jobs', label: t('tech.tabs.jobs'), icon: I.Wrench },
    { name: 'sync', label: t('tech.tabs.sync'), icon: I.CloudUpload, badge: pending },
    { name: 'tech-profile', label: t('tech.tabs.profile'), icon: I.UserRound },
  ];
  return <Bar {...p} items={items} />;
}
