import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { getApi, type AckAction, type Alert, type AlertPage } from '@/api';
import { newId } from '@/lib/id';
import { subscribeAlertChanges } from '@/realtime/alertsRealtime';

export type AlertFilter = 'open' | 'all';
export const alertsKey = (filter: AlertFilter) => ['alerts', filter] as const;
export const alertKey = (id: string) => ['alert', id] as const;

export function useAlerts(filter: AlertFilter) {
  return useInfiniteQuery({
    queryKey: alertsKey(filter),
    queryFn: ({ pageParam }) => getApi().listAlerts({ cursor: pageParam, status: filter }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: 60_000, // safety net if realtime silently drops
  });
}

export function useAlert(id: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: alertKey(id),
    queryFn: () => getApi().getAlert(id),
    // Seed from the list cache so the detail renders instantly (and offline).
    initialData: () => {
      for (const [, data] of qc.getQueriesData<InfiniteData<AlertPage>>({ queryKey: ['alerts'] })) {
        const hit = data?.pages.flatMap((p) => p.items).find((a) => a.alert_id === id);
        if (hit) return hit;
      }
      return undefined;
    },
    initialDataUpdatedAt: 0,
  });
}

const STATUS_FOR: Record<AckAction, Alert['status']> = {
  ack: 'acknowledged',
  false_alarm: 'false_alarm',
  real_incident: 'real_incident',
  escalate: 'escalated',
};

function patchAlert(qc: ReturnType<typeof useQueryClient>, id: string, patch: Partial<Alert>) {
  qc.setQueryData<Alert>(alertKey(id), (a) => (a ? { ...a, ...patch } : a));
  qc.setQueriesData<InfiniteData<AlertPage>>({ queryKey: ['alerts'] }, (d) =>
    d ? { ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.map((a) => (a.alert_id === id ? { ...a, ...patch } : a)) })) } : d,
  );
}

/**
 * Ack / false alarm / real incident. Optimistic, with rollback on failure. The
 * Idempotency-Key is stable per (alert, action) for the lifetime of the screen so
 * a retry after a timeout cannot double-apply on the gateway.
 */
export function useAckAlert(alertId: string) {
  const qc = useQueryClient();
  const keys = useRef(new Map<AckAction, string>());
  return useMutation({
    mutationFn: (action: AckAction) => {
      let key = keys.current.get(action);
      if (!key) {
        key = newId();
        keys.current.set(action, key);
      }
      return getApi().ackAlert(alertId, { action }, key);
    },
    onMutate: async (action) => {
      await qc.cancelQueries({ queryKey: ['alerts'] });
      await qc.cancelQueries({ queryKey: alertKey(alertId) });
      const prevDetail = qc.getQueryData<Alert>(alertKey(alertId));
      const prevLists = qc.getQueriesData<InfiniteData<AlertPage>>({ queryKey: ['alerts'] });
      patchAlert(qc, alertId, { status: STATUS_FOR[action] });
      return { prevDetail, prevLists };
    },
    onError: (_e, _a, ctx) => {
      if (!ctx) return;
      qc.setQueryData(alertKey(alertId), ctx.prevDetail);
      for (const [k, v] of ctx.prevLists) qc.setQueryData(k, v);
    },
    onSuccess: (res) => patchAlert(qc, alertId, { status: res.status, acked_at: res.acked_at }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['alerts'] });
    },
  });
}

/** Keeps alert queries fresh from Realtime while mounted. */
export function useAlertsRealtime(tenantId: string | null | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!tenantId) return;
    return subscribeAlertChanges(tenantId, (c) => {
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      if (c.alertId) void qc.invalidateQueries({ queryKey: alertKey(c.alertId) });
    });
  }, [tenantId, qc]);
}
