import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Icon, type LucideIcon } from './icons';
import { Text } from './Text';
import { useTheme } from './theme';

export type TimelineItem = { key: string; icon: LucideIcon; tone?: string; title: string; subtitle?: string; meta?: string; right?: ReactNode; children?: ReactNode };

/** Vertical timeline (escalation chain, incident thread, audit trail). */
export function Timeline({ items }: { items: TimelineItem[] }) {
  const { c } = useTheme();
  return (
    <View>
      {items.map((it, i) => (
        <View key={it.key} style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ alignItems: 'center', width: 28 }}>
            <View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: (it.tone ?? c.muted) + '22', borderWidth: 1, borderColor: (it.tone ?? c.muted) + '66', alignItems: 'center', justifyContent: 'center' }}>
              <Icon as={it.icon} size={14} color={it.tone ?? c.muted} />
            </View>
            {i < items.length - 1 ? <View style={{ width: 2, flex: 1, backgroundColor: c.border, marginVertical: 2 }} /> : null}
          </View>
          <View style={{ flex: 1, paddingBottom: i < items.length - 1 ? 16 : 0, paddingTop: 3 }} accessible accessibilityLabel={[it.title, it.subtitle, it.meta].filter(Boolean).join(', ')}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Text variant="label" weight="600">{it.title}</Text>
                {it.subtitle ? <Text variant="caption" tone="muted">{it.subtitle}</Text> : null}
              </View>
              {it.meta ? <Text variant="caption" tone="faint">{it.meta}</Text> : null}
              {it.right}
            </View>
            {it.children ? <View style={{ marginTop: 8 }}>{it.children}</View> : null}
          </View>
        </View>
      ))}
    </View>
  );
}
