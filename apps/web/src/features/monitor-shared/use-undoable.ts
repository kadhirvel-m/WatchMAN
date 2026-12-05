'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ApiError } from '@/lib/api/client';
import { toast } from '@/components/ds/toast';
import { useErrorMessage } from '@/components/ds/states';
import { noteWriteError } from './ui';

/**
 * Generic optimistic action with an Undo window (U9), the same contract as src/features/alerts/use-alert-action.ts:
 * the caches are patched at once, a toast offers Undo for `undoMs`, the request is only sent when the
 * window closes (or the page hides/unmounts), and any failure rolls the caches back. 409/412 → `onConflict`.
 */
export interface UndoableSpec<A> {
  /** Query keys (prefixes) to snapshot before patching. */
  keys: (args: A) => QueryKey[];
  /** Patch the cached data optimistically. */
  apply: (qc: QueryClient, args: A) => void;
  /** Send the change. */
  commit: (args: A) => Promise<unknown>;
  /** Keys to invalidate once settled. */
  invalidate?: (args: A) => QueryKey[];
  undoMs?: number;
  onConflict?: (args: A) => void;
  onCommitted?: (args: A) => void;
}

interface Pending<A> {
  args: A;
  snap: [QueryKey, unknown][];
  timer: ReturnType<typeof setTimeout>;
  toastId: string | number;
}

export function useUndoable<A>(spec: UndoableSpec<A>) {
  const qc = useQueryClient();
  const t = useTranslations('monShared');
  const errMsg = useErrorMessage();
  const specRef = useRef(spec);
  const errRef = useRef(errMsg);
  useEffect(() => {
    specRef.current = spec;
    errRef.current = errMsg;
  });
  const pending = useRef(new Map<number, Pending<A>>());
  const seq = useRef(0);
  const [busy, setBusy] = useState(0);

  const commit = useCallback(
    async (p: Pending<A>) => {
      const s = specRef.current;
      try {
        await s.commit(p.args);
        s.onCommitted?.(p.args);
        return true;
      } catch (err) {
        p.snap.forEach(([k, v]) => qc.setQueryData(k, v));
        noteWriteError(err);
        if (err instanceof ApiError && err.isConflict) {
          toast.error(t('conflictToast'));
          s.onConflict?.(p.args);
        } else toast.error(errRef.current(err));
        return false;
      } finally {
        (s.invalidate?.(p.args) ?? s.keys(p.args)).forEach((k) => void qc.invalidateQueries({ queryKey: k }));
      }
    },
    [qc, t],
  );

  const run = useCallback(
    async (args: A, message: string) => {
      const s = specRef.current;
      const keys = s.keys(args);
      await Promise.all(keys.map((k) => qc.cancelQueries({ queryKey: k })));
      const snap = keys.flatMap((k) => qc.getQueriesData({ queryKey: k }));
      s.apply(qc, args);
      const id = ++seq.current;
      const undoMs = s.undoMs ?? 5000;
      const toastId = toast.success(message, {
        duration: undoMs,
        action: {
          label: t('undo'),
          onClick: () => {
            const p = pending.current.get(id);
            if (!p) return;
            clearTimeout(p.timer);
            pending.current.delete(id);
            p.snap.forEach(([k, v]) => qc.setQueryData(k, v));
            setBusy(pending.current.size);
            toast(t('undone'), { duration: 2500 });
          },
        },
      });
      const timer = setTimeout(() => {
        const p = pending.current.get(id);
        if (!p) return;
        pending.current.delete(id);
        setBusy(pending.current.size);
        void commit(p);
      }, undoMs);
      pending.current.set(id, { args, snap, timer, toastId });
      setBusy(pending.current.size);
    },
    [qc, commit, t],
  );

  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  });
  useEffect(() => {
    const map = pending.current;
    const flush = () => {
      for (const p of map.values()) {
        clearTimeout(p.timer);
        void commitRef.current(p);
      }
      map.clear();
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, []);

  return { run, pending: busy };
}
