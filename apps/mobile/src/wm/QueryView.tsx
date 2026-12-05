import type { UseQueryResult } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Pressable, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { useActiveSite } from '@/data/queries';
import { ListRow } from '@/ds/controls';
import { Icon, I, type LucideIcon } from '@/ds/icons';
import { BottomSheet } from '@/ds/Sheet';
import { EmptyState, ErrorState, ListSkeleton } from '@/ds/states';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';

/**
 * Standard loading / error / empty handling for a query. Cached data always wins over an
 * error (offline → the user keeps seeing the last data; the banner explains why).
 */
export function QueryView<T>({
  q, children, skeleton, isEmpty, empty,
}: {
  q: Pick<UseQueryResult<T>, 'data' | 'error' | 'isPending' | 'refetch'>;
  children: (data: T) => ReactNode;
  skeleton?: ReactNode;
  isEmpty?: (d: T) => boolean;
  empty?: { icon?: LucideIcon; title: string; body?: string; actionLabel?: string; onAction?: () => void };
}) {
  if (q.data === undefined) {
    if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
    return <>{skeleton ?? <ListSkeleton />}</>;
  }
  if (isEmpty?.(q.data) && empty) return <EmptyState {...empty} />;
  return <>{children(q.data)}</>;
}

/** Active-site chip + picker sheet. Hidden when the user has a single site. */
export function SiteSwitcher() {
  const { t } = useTranslation();
  const { c } = useTheme();
  const { site, sites, setSite } = useActiveSite();
  const [open, setOpen] = useState(false);
  if (sites.length < 2 || !site) return null;
  return (
    <>
      <Pressable
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={t('sites.switchA11y', { site: site.name })}
        testID="site-switcher"
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', minHeight: 36, paddingHorizontal: 12, borderRadius: 18, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface }}
      >
        <Icon as={I.MapPin} size={14} color={c.primary} />
        <Text variant="label" weight="600" numberOfLines={1} style={{ maxWidth: 220 }}>{site.name}</Text>
        <Icon as={I.ChevronDown} size={14} color={c.muted} />
      </Pressable>
      <BottomSheet visible={open} onClose={() => setOpen(false)} title={t('sites.pick')}>
        <View style={{ borderRadius: 10, borderWidth: 1, borderColor: c.border, overflow: 'hidden' }}>
          {sites.map((s) => (
            <ListRow
              key={s.site_id}
              title={s.name}
              icon={I.Store}
              right={s.site_id === site.site_id ? <Icon as={I.Check} size={18} color={c.primary} /> : undefined}
              onPress={() => {
                setSite(s.site_id);
                setOpen(false);
              }}
            />
          ))}
        </View>
      </BottomSheet>
    </>
  );
}
