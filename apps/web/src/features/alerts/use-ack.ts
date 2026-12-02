'use client';
import { useMutation, useQueryClient, type InfiniteData, type QueryKey } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { api } from '@/lib/api/client';
import type { AckAction, Alert, AlertStatus, Page } from '@/lib/api/types';
import { useErrorMessage } from '@/components/common/states';

/** Alert lists are cached either as a plain page or as an infinite query. */
type CachedList = Page<Alert> | InfiniteData<Page<Alert>, string>;

export const ACK_STATUS: Record<AckAction, AlertStatus> = { ack: 'acknowledged', false_alarm: 'false_alarm', real_incident: 'real_incident', escalate: 'escalated', resolve: 'resolved' };

/** Optimistically updates every cached alert list + the detail, rolling back on failure. */
export function useAckAlert() {
  const qc = useQueryClient();
  const t = useTranslations('alerts');
  const errMsg = useErrorMessage();
  return useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: AckAction; note?: string }) => api.ackAlert(id, action, note),
    onMutate: async ({ id, action }) => {
      await qc.cancelQueries({ queryKey: ['alerts'] });
      await qc.cancelQueries({ queryKey: ['alert', id] });
      const lists = qc.getQueriesData<CachedList>({ queryKey: ['alerts'] });
      const detail = qc.getQueryData<Alert>(['alert', id]);
      const status = ACK_STATUS[action];
      const patch = (p: Page<Alert>): Page<Alert> => ({ ...p, items: p.items.map((a) => (a.id === id ? { ...a, status } : a)) });
      lists.forEach(([key, data]) => {
        if (!data) return;
        if ('pages' in data) qc.setQueryData<InfiniteData<Page<Alert>, string>>(key, { ...data, pages: data.pages.map(patch) });
        else if ('items' in data) qc.setQueryData<Page<Alert>>(key, patch(data));
      });
      if (detail) qc.setQueryData<Alert>(['alert', id], { ...detail, status });
      return { lists, detail };
    },
    onError: (err, { id }, ctx) => {
      ctx?.lists.forEach(([key, data]: [QueryKey, CachedList | undefined]) => qc.setQueryData(key, data));
      if (ctx?.detail) qc.setQueryData(['alert', id], ctx.detail);
      toast.error(errMsg(err));
    },
    onSuccess: (alert, { action }) => {
      qc.setQueryData(['alert', alert.id], alert);
      void qc.invalidateQueries({ queryKey: ['alert-acks', alert.id] });
      toast.success(t(`ackDone.${action}`));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ['alerts'] });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
}
