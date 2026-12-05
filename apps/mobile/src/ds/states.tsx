import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { isApiError } from '@/api/errors';

import { Button } from './Button';
import { Icon, I, type LucideIcon } from './icons';
import { Skeleton } from './controls';
import { Text } from './Text';
import { useTheme } from './theme';
import { radius } from './tokens';

function StateFrame({ icon, tone, title, body, children, testID }: { icon: LucideIcon; tone?: string; title: string; body?: string; children?: ReactNode; testID?: string }) {
  const { c } = useTheme();
  return (
    <View testID={testID} accessibilityRole="summary" style={{ alignItems: 'center', paddingVertical: 32, paddingHorizontal: 24, gap: 10 }}>
      <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: c.surface2, borderWidth: 1, borderColor: c.border, alignItems: 'center', justifyContent: 'center' }}>
        <Icon as={icon} size={24} color={tone ?? c.muted} />
      </View>
      <Text variant="h3" center accessibilityRole="header">{title}</Text>
      {body ? <Text variant="body" tone="muted" center style={{ maxWidth: 320 }}>{body}</Text> : null}
      {children ? <View style={{ marginTop: 6, gap: 8, alignItems: 'center' }}>{children}</View> : null}
    </View>
  );
}

export function EmptyState({ icon = I.CircleCheck, title, body, actionLabel, onAction, testID = 'state-empty' }: { icon?: LucideIcon; title: string; body?: string; actionLabel?: string; onAction?: () => void; testID?: string }) {
  return (
    <StateFrame icon={icon} title={title} {...(body ? { body } : {})} testID={testID}>
      {actionLabel && onAction ? <Button label={actionLabel} onPress={onAction} variant="secondary" /> : null}
    </StateFrame>
  );
}

/** Error with retry. 403 renders the permission-denied state instead; offline errors explain cached data. */
export function ErrorState({ error, onRetry, testID = 'state-error' }: { error: unknown; onRetry?: () => void; testID?: string }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  if (isApiError(error) && error.kind === 'forbidden') return <PermissionDenied />;
  const kind = isApiError(error) ? error.kind : 'unknown';
  const offline = kind === 'network' || kind === 'timeout';
  return (
    <StateFrame icon={offline ? I.WifiOff : I.CircleAlert} tone={offline ? c.warning : c.destructive} title={t(offline ? 'states.offlineTitle' : 'states.errorTitle')} body={t(`errors.${kind}`, { defaultValue: t('errors.unknown') })} testID={testID}>
      {onRetry ? <Button label={t('common.retry')} icon={I.RefreshCw} onPress={onRetry} variant="secondary" testID="retry" /> : null}
      {isApiError(error) && error.requestId ? <Text variant="mono" tone="faint">{t('states.requestId', { id: error.requestId.slice(0, 8) })}</Text> : null}
    </StateFrame>
  );
}

export function PermissionDenied({ body }: { body?: string }) {
  const { t } = useTranslation();
  return <StateFrame icon={I.Lock} title={t('states.deniedTitle')} body={body ?? t('states.deniedBody')} testID="state-denied" />;
}

/** Skeleton list for initial loads (screen reader hears one "Loading" label). */
export function ListSkeleton({ rows = 4, media }: { rows?: number; media?: boolean }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  return (
    <View testID="state-loading" accessible accessibilityLabel={t('common.loading')} accessibilityRole="progressbar" style={{ gap: 10 }}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 12, padding: 12, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface }}>
          {media ? <Skeleton w={96} h={62} r={8} /> : <Skeleton w={36} h={36} r={18} />}
          <View style={{ flex: 1, gap: 8, justifyContent: 'center' }}>
            <Skeleton w="70%" h={14} />
            <Skeleton w="45%" h={11} />
            {media ? <Skeleton w="30%" h={16} r={8} /> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

export function CardSkeleton({ h = 120 }: { h?: number }) {
  const { t } = useTranslation();
  return (
    <View accessible accessibilityLabel={t('common.loading')} testID="state-loading">
      <Skeleton h={h} r={10} />
    </View>
  );
}
