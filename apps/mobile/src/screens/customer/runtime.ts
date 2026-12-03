import { useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { getApi } from '@/api';
import { useAuth } from '@/auth/AuthProvider';
import { useOutboxEvents } from '@/data/actions';
import { getOutbox, useOutboxRunner } from '@/offline/outboxRuntime';
import { configureNotificationHandler, ensureAlertCategory, ensureAndroidChannels, registerForPush, subscribeToNotificationOpens } from '@/notifications/push';
import { subscribeAlertChanges } from '@/realtime/alertsRealtime';
import { setReporterUser } from '@/telemetry/errorReporter';

/**
 * Everything customer mode needs while signed in: realtime alert refresh, push registration
 * with actionable categories (OK seen / False alarm / Escalate from the notification itself),
 * deep links from notifications and the outbox runner.
 */
export function useCustomerRuntime() {
  const { me } = useAuth();
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  useOutboxRunner();
  useOutboxEvents();

  useEffect(() => {
    setReporterUser(me?.user_id ?? null);
  }, [me?.user_id]);

  useEffect(() => {
    if (!me?.tenant_id) return;
    return subscribeAlertChanges(me.tenant_id, (c) => {
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      if (c.alertId) void qc.invalidateQueries({ queryKey: ['alert', c.alertId] });
    });
  }, [me?.tenant_id, qc]);

  useEffect(() => {
    configureNotificationHandler();
    void ensureAndroidChannels({ critical: t('push.channelCritical'), alerts: t('push.channelAlerts'), general: t('push.channelGeneral') })
      .then(() => ensureAlertCategory({ ack: t('alerts.action.ack'), false_alarm: t('alerts.action.false_alarm'), escalate: t('alerts.action.escalate') }))
      .then(() => registerForPush(getApi(), i18n.language === 'ta' ? 'ta' : 'en'))
      .catch(() => undefined);
    return subscribeToNotificationOpens((alertId, action) => {
      if (action) {
        // Responded from the notification: queue it (works offline) and don't open the app UI.
        void getOutbox().enqueue({ type: 'alert.ack', alertId, action }).then(() => getOutbox().process());
        return;
      }
      router.push(`/alerts/${encodeURIComponent(alertId)}`);
    });
    // Registration runs once per sign-in.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}
