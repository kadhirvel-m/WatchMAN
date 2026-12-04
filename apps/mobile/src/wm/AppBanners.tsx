import { router } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Banner } from '@/ds/Banner';
import { I } from '@/ds/icons';
import { useAppStatus } from '@/data/appStatus';
import { dayIst, timeIst } from '@/lib/time';

/**
 * The cross-cutting status stack, in priority order: an active emergency always wins,
 * then connectivity (with the number of queued actions), maintenance, non-payment from the
 * /me billing state (paused, read-only or grace — P11) and stale data. Same order as the web shell. Each strip is text + icon, never colour alone.
 */
export function AppBanners() {
  const { t } = useTranslation();
  const s = useAppStatus();
  return (
    <View>
      {s.emergency ? (
        <Banner
          testID="banner-emergency"
          tone="solidDanger"
          icon={I.ShieldAlert}
          title={`${t(`banners.emergency.${s.emergency.action}`, { defaultValue: t('banners.emergency.generic') })}${s.emergency.drill ? ` (${t('banners.drill')})` : ''}${s.emergency.count > 1 ? ` · ${t('banners.emergencyMore', { count: s.emergency.count - 1 })}` : ''}`}
          body={s.emergency.until ? t('banners.emergencyUntil', { time: timeIst(s.emergency.until) }) : t('banners.emergencyBody')}
          actionLabel={t('common.view')}
          onAction={() => router.push('/emergency')}
        />
      ) : null}
      {!s.online ? (
        <Banner
          testID="banner-offline"
          tone="warning"
          icon={I.WifiOff}
          title={t('banners.offline')}
          body={s.queued ? t('banners.queued', { count: s.queued }) : t('banners.offlineBody')}
        />
      ) : s.queued ? (
        <Banner testID="banner-sending" tone="neutral" icon={I.CloudUpload} title={t('banners.sending', { count: s.queued })} />
      ) : null}
      {s.maintenance ? (
        <Banner
          testID="banner-maintenance"
          tone="info"
          icon={I.Wrench}
          title={t(s.maintenance.scope === 'platform' ? 'banners.maintenance' : 'banners.maintenanceSite', { time: timeIst(s.maintenance.endsAt) })}
          body={s.maintenance.reason || undefined}
        />
      ) : null}
      {s.billing.state === 'paused' ? (
        <Banner testID="banner-paused" tone="danger" icon={I.Pause} title={t('banners.paused')} body={t('banners.pausedBody')} />
      ) : s.readOnly ? (
        <Banner testID="banner-readonly" tone="gold" icon={I.Lock} title={t('banners.readOnly')} body={t('banners.readOnlyBody')} />
      ) : s.billing.state === 'grace' ? (
        <Banner
          testID="banner-grace"
          tone="warning"
          icon={I.TriangleAlert}
          title={s.billing.graceUntil ? t('banners.grace', { date: dayIst(s.billing.graceUntil) }) : t('banners.graceNoDate')}
          body={t('banners.graceBody')}
        />
      ) : null}
      {s.stale && s.online ? <Banner testID="banner-stale" tone="neutral" icon={I.History} title={t('banners.stale')} /> : null}
    </View>
  );
}
