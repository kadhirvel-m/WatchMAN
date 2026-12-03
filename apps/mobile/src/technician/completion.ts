/**
 * Job completion upload. The signed completion report is saved on the device first; it is
 * sent with a stable idempotency key (one per job) so a retry after a dropped connection can
 * never complete the job twice. Pending reports retry whenever the device comes back online.
 */
import { onlineManager, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { getApi } from '@/api';

import { useJobStore, type JobProgress } from './jobStore';

export const completionKey = (jobId: string) => `job-complete-${jobId}`;

export async function sendCompletion(jobId: string, p: JobProgress, qc?: QueryClient): Promise<boolean> {
  if (!p.signature) return false;
  try {
    await getApi().completeJob(
      jobId,
      {
        parts: Object.entries(p.parts).filter(([, q]) => q > 0).map(([sku, qty]) => ({ sku, qty })),
        signature_svg: p.signature,
        signed_by: p.signedBy.trim(),
        checklist: { ...p.checklist, ...Object.fromEntries(Object.entries(p.steps).map(([k, v]) => [`step_${k}`, v])) },
      },
      completionKey(jobId),
    );
    useJobStore.getState().update(jobId, () => ({ completion: 'done', steps: { ...p.steps, signature: true } }));
    void qc?.invalidateQueries({ queryKey: ['jobs'] });
    void qc?.invalidateQueries({ queryKey: ['job', jobId] });
    return true;
  } catch {
    useJobStore.getState().update(jobId, () => ({ completion: 'pending' }));
    return false;
  }
}

export async function flushCompletions(qc?: QueryClient): Promise<void> {
  const jobs = useJobStore.getState().jobs;
  for (const [id, p] of Object.entries(jobs)) if (p.completion === 'pending') await sendCompletion(id, p, qc);
}

/** Mounted once in the technician layout. */
export function useCompletionRunner(): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (onlineManager.isOnline()) void flushCompletions(qc);
    return onlineManager.subscribe((online) => {
      if (online) void flushCompletions(qc);
    });
  }, [qc]);
}
