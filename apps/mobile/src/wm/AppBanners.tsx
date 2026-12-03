import { router } from 'expo-router';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Banner } from '@/ds/Banner';
import { I } from '@/ds/icons';
import { useAppStatus } from '@/data/appStatus';
import { timeIst } from '@/lib/time';

/**
 * The cross-cutting status stack, in priority order: an active emergency always wins,
 * then connectivity (with the number of queued actions), maintenance, read-only
 * (non-payment, P11) and stale data. Each strip is text + icon, never colour alone.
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
          title={t(`banners.emergency.${s.emergency.action}`, { defaultValue: t('banners.emergency.generic') })}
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
        <Banner testID="banner-maintenance" tone="info" icon={I.Wrench} title={t('banners.maintenance', { time: timeIst(s.maintenance.endsAt) })} body={s.maintenance.reason} />
      ) : null}
      {s.readOnly ? (
        <Banner testID="banner-readonly" tone="gold" icon={I.Lock} title={t('banners.readOnly')} body={t('banners.readOnlyBody')} />
      ) : null}
      {s.stale && s.online ? <Banner testID="banner-stale" tone="neutral" icon={I.History} title={t('banners.stale')} /> : null}
    </View>
  );
}
