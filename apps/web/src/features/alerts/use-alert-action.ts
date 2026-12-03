'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient, type InfiniteData, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { api, ApiError } from '@/lib/api/client';
import type { AckAction, Alert, AlertStatus, Page } from '@/lib/api/types';
import { toast } from '@/components/ds/toast';
import { useErrorMessage } from '@/components/ds/states';

type CachedList = Page<Alert> | InfiniteData<Page<Alert>, string>;
export const ACTION_STATUS: Record<AckAction, AlertStatus> = { ack: 'acknowledged', false_alarm: 'false_alarm', real_incident: 'real_incident', escalate: 'escalated', resolve: 'resolved' };

interface Snapshot {
  lists: [QueryKey, CachedList | undefined][];
  detail: Alert | undefined;
}

function applyOptimistic(qc: QueryClient, id: string, status: AlertStatus): Snapshot {
  const lists = qc.getQueriesData<CachedList>({ queryKey: ['alerts'] });
  const detail = qc.getQueryData<Alert>(['alert', id]);
  const patch = (p: Page<Alert>): Page<Alert> => ({ ...p, items: p.items.map((a) => (a.id === id ? { ...a, status } : a)) });
  lists.forEach(([key, data]) => {
    if (!data) return;
    if ('pages' in data) qc.setQueryData<InfiniteData<Page<Alert>, string>>(key, { ...data, pages: data.pages.map(patch) });
    else if ('items' in data) qc.setQueryData<Page<Alert>>(key, patch(data));
  });
  if (detail) qc.setQueryData<Alert>(['alert', id], { ...detail, status });
  return { lists, detail };
}

function rollback(qc: QueryClient, id: string, snap: Snapshot) {
  snap.lists.forEach(([key, data]) => qc.setQueryData(key, data));
  if (snap.detail) qc.setQueryData(['alert', id], snap.detail);
}

interface Pending {
  id: string;
  action: AckAction;
  note?: string | undefined;
  snap: Snapshot;
  timer: ReturnType<typeof setTimeout>;
  toastId: string | number;
}

export interface AlertActionInput {
  id: string;
  action: AckAction;
  note?: string | undefined;
}

/**
 * Responding to an alert, the forgiving way:
 *  1. the UI updates at once (optimistic) and a toast offers Undo for `undoMs`;
 *  2. the gateway is only called when that window closes (or the page unmounts), because an
 *     acknowledgement cannot be un-sent — Undo simply cancels the pending request;
 *  3. on failure the optimistic change is rolled back; a 409/412 edit conflict additionally
 *     reloads the alert and reports `conflict` so the page can explain what happened.
 * Escalation pages people, so it is never deferred (and has its own confirmation dialog).
 */
export function useAlertAction({ undoMs = 5000, onConflict }: { undoMs?: number; onConflict?: (id: string) => void } = {}) {
  const qc = useQueryClient();
  const t = useTranslations('alerts');
  const tw = useTranslations('wm.alert');
  const errMsgFn = useErrorMessage();
  const errMsgRef = useRef(errMsgFn);
  const pending = useRef(new Map<string, Pending>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const onConflictRef = useRef(onConflict);
  useEffect(() => {
    onConflictRef.current = onConflict;
    errMsgRef.current = errMsgFn;
  });

  const sync = useCallback(() => setBusy(new Set(pending.current.keys())), []);

  const commit = useCallback(
    async (p: Pick<Pending, 'id' | 'action' | 'note' | 'snap'>) => {
      try {
        const alert = await api.ackAlert(p.id, p.action, p.note?.trim() || undefined);
        qc.setQueryData(['alert', p.id], alert);
        void qc.invalidateQueries({ queryKey: ['alert-acks', p.id] });
        void qc.invalidateQueries({ queryKey: ['alert-audit', p.id] });
        return true;
      } catch (err) {
        rollback(qc, p.id, p.snap);
        if (err instanceof ApiError && err.isConflict) {
          toast.error(tw('conflictToast'));
          void qc.invalidateQueries({ queryKey: ['alert', p.id] });
          onConflictRef.current?.(p.id);
        } else {
          toast.error(errMsgRef.current(err));
        }
        return false;
      } finally {
        void qc.invalidateQueries({ queryKey: ['alerts'] });
        void qc.invalidateQueries({ queryKey: ['dashboard'] });
        void qc.invalidateQueries({ queryKey: ['alert-history'] });
      }
    },
    [qc, tw],
  );

  const flush = useCallback(
    (id?: string) => {
      const items = id ? [pending.current.get(id)].filter((x): x is Pending => Boolean(x)) : [...pending.current.values()];
      return Promise.all(
        items.map((p) => {
          clearTimeout(p.timer);
          pending.current.delete(p.id);
          toast.dismiss(p.toastId);
          return commit(p);
        }),
      ).then((r) => {
        sync();
        return r;
      });
    },
    [commit, sync],
  );

  const undo = useCallback(
    (id: string) => {
      const p = pending.current.get(id);
      if (!p) return;
      clearTimeout(p.timer);
      pending.current.delete(id);
      rollback(qc, id, p.snap);
      sync();
      toast(tw('undone'), { duration: 2500 });
    },
    [qc, sync, tw],
  );

  const run = useCallback(
    async ({ id, action, note }: AlertActionInput): Promise<void> => {
      if (pending.current.has(id)) await flush(id);
      await qc.cancelQueries({ queryKey: ['alerts'] });
      await qc.cancelQueries({ queryKey: ['alert', id] });
      const snap = applyOptimistic(qc, id, ACTION_STATUS[action]);
      if (action === 'escalate' || undoMs <= 0) {
        const ok = await commit({ id, action, note, snap });
        if (ok) toast.success(t(`ackDone.${action}`));
        return;
      }
      const toastId = toast.success(t(`ackDone.${action}`), {
        duration: undoMs,
        action: { label: tw('undo'), onClick: () => undo(id) },
      });
      const timer = setTimeout(() => {
        const p = pending.current.get(id);
        if (!p) return;
        pending.current.delete(id);
        sync();
        void commit(p);
      }, undoMs);
      pending.current.set(id, { id, action, note, snap, timer, toastId });
      sync();
    },
    [qc, undoMs, commit, flush, undo, sync, t, tw],
  );

  // Never lose a response: send whatever is still waiting when the page is hidden or the view unmounts.
  // Bound once (refs carry the latest callbacks) so re-renders can never flush the undo window early.
  const commitRef = useRef(commit);
  const flushRef = useRef(flush);
  useEffect(() => {
    commitRef.current = commit;
    flushRef.current = flush;
  });
  useEffect(() => {
    const map = pending.current;
    const onHide = () => void flushRef.current();
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      for (const p of map.values()) {
        clearTimeout(p.timer);
        void commitRef.current(p);
      }
      map.clear();
    };
  }, []);

  return { run, undo, flush, busy };
}
