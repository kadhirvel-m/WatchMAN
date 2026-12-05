/**
 * User actions with optimistic UI, 5-second undo and offline queueing — all routed
 * through the persisted outbox so nothing is lost if the app is killed or offline.
 */
import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import type { AlertPage, Alert, AckAction, AlertStatus } from '@/api/types';
import { isApiError } from '@/api/errors';
import { haptic } from '@/ds/motion';
import { useToast } from '@/ds/Toast';
import { getOutbox } from '@/offline/outboxRuntime';
import type { OutboxAction } from '@/offline/outbox';

export const UNDO_MS = 5000;
const STATUS: Record<AckAction, AlertStatus> = { ack: 'acknowledged', false_alarm: 'false_alarm', real_incident: 'real_incident', escalate: 'escalated' };

type Snapshot = [readonly unknown[], unknown][];
function patchAlert(qc: QueryClient, alertId: string, patch: Partial<Alert>): Snapshot {
  const snap = qc.getQueriesData({ queryKey: ['alerts'] }).concat(qc.getQueriesData({ queryKey: ['alert', alertId] }));
  qc.setQueriesData<AlertPage>({ queryKey: ['alerts'] }, (p) => (p ? { ...p, items: p.items.map((a) => (a.alert_id === alertId ? { ...a, ...patch } : a)) } : p));
  qc.setQueryData<Alert>(['alert', alertId], (a) => (a ? { ...a, ...patch } : a));
  return snap as Snapshot;
}
function restore(qc: QueryClient, snap: Snapshot) {
  snap.forEach(([key, data]) => qc.setQueryData(key, data));
}

/** Respond to an alert (OK seen / False alarm / Real issue / Escalate). Escalation is immediate; the rest get a 5 s undo. */
export function useAlertAction() {
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  return useCallback(
    async (alert: Pick<Alert, 'alert_id'>, action: AckAction, note?: string) => {
      const snap = patchAlert(qc, alert.alert_id, { status: STATUS[action], acked_at: new Date().toISOString() });
      const delayMs = action === 'escalate' ? 0 : UNDO_MS;
      const ob = getOutbox();
      const item = await ob.enqueue({ type: 'alert.ack', alertId: alert.alert_id, action, ...(note ? { note } : {}) }, { delayMs });
      if (action === 'escalate') haptic.warn();
      else haptic.confirm();
      const offline = !onlineManager.isOnline();
      toast.show({
        message: t(`alerts.done.${action}`) + (offline ? ` · ${t('offline.queuedShort')}` : ''),
        tone: action === 'escalate' ? 'warning' : 'success',
        ...(delayMs
          ? {
              actionLabel: t('common.undo'),
              onAction: () => {
                void ob.cancel(item.id).then((ok) => {
                  if (ok) {
                    restore(qc, snap);
                    toast.show({ message: t('alerts.undone') });
                  } else toast.show({ message: t('alerts.undoTooLate'), tone: 'warning' });
                });
              },
            }
          : {}),
      });
      if (!delayMs) void ob.process();
    },
    [qc, toast, t],
  );
}

/** Queue any other outbox action (thread ack, snooze, arm) with optimistic invalidation. */
export function useQueuedAction() {
  const toast = useToast();
  const { t } = useTranslation();
  return useCallback(
    async (action: OutboxAction, successMessage: string) => {
      const ob = getOutbox();
      await ob.enqueue(action);
      haptic.confirm();
      const offline = !onlineManager.isOnline();
      toast.show({ message: offline ? `${successMessage} · ${t('offline.queuedShort')}` : successMessage, tone: 'success' });
      if (!offline) await ob.process();
    },
    [toast, t],
  );
}

/** Mount once (customer layout): refreshes data after sends, rolls back + explains permanent failures. */
export function useOutboxEvents() {
  const qc = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation();
  useEffect(
    () =>
      getOutbox().onEvent((e) => {
        const roots = ['alerts', 'alert', 'dashboard', 'threads', 'thread', 'snoozes', 'arm', 'inbox'];
        roots.forEach((r) => void qc.invalidateQueries({ queryKey: [r] }));
        if (e.kind === 'failed') {
          const code = isApiError(e.error) ? (e.error.problem?.code ?? e.error.kind) : 'unknown';
          toast.show({ message: t(code === 'tenant_read_only' ? 'readOnly.actionBlocked' : 'offline.actionFailed'), tone: 'danger' });
          void getOutbox().discard(e.item.id);
        }
      }),
    [qc, toast, t],
  );
}
