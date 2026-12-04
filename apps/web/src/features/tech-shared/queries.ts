'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ApiError, API_BASE, get, patch, post } from '@/lib/api/client';
import type { SiteSurvey, TechJob } from '@/lib/api/types';
import { toast } from '@/components/ds/toast';
import { useErrorMessage } from '@/components/ds/states';
import { ETAG } from './model';
import { enqueue } from './queue';

const JOBS_CACHE = 'wm.tech.jobs';

/** Jobs list; the last good copy is kept on the device so the list opens offline (marked stale). */
export function useJobs() {
  return useQuery({
    queryKey: ['tech', 'jobs'],
    // Run even when the browser reports offline so the saved copy is served instead of a paused query.
    networkMode: 'always',
    queryFn: async () => {
      try {
        const p = await get('/technician/jobs');
        try { localStorage.setItem(JOBS_CACHE, JSON.stringify({ at: new Date().toISOString(), items: p.items })); } catch { /* quota */ }
        return { items: p.items, cachedAt: null as string | null };
      } catch (e) {
        if (!(e instanceof ApiError) || e.status === 0 || e.status >= 500) {
          try {
            const raw = localStorage.getItem(JOBS_CACHE);
            if (raw) {
              const c = JSON.parse(raw) as { at: string; items: TechJob[] };
              return { items: c.items, cachedAt: c.at };
            }
          } catch { /* corrupt cache */ }
        }
        throw e;
      }
    },
  });
}

export function useJob(id: string) {
  return useQuery({ queryKey: ['tech', 'job', id], queryFn: () => get('/technician/jobs/{id}', { params: { id } }), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2 });
}

export function useSurvey(id: string) {
  return useQuery({ queryKey: ['tech', 'survey', id], queryFn: () => get('/site-surveys/{id}', { params: { id } }), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2 });
}

export type SurveyPatch = { checklist?: Record<string, unknown>; upload_mbps?: number; jitter_ms?: number; notes?: string; photo_keys?: string[]; status?: 'draft' | 'submitted' };

/**
 * PATCH the job's survey with If-Match. Offline → queued (optimistic cache update, "saved on this device").
 * 412 → rethrown as a conflict so the screen can offer "reload / keep mine".
 */
export function useSaveSurvey(id: string, opts: { onConflict?: (server: SiteSurvey | null) => void; silent?: boolean } = {}) {
  const t = useTranslations('techJobs');
  const errMsg = useErrorMessage();
  const qc = useQueryClient();
  const key = ['tech', 'survey', id];
  return useMutation({
    // Offline saves go to the device queue, so never let React Query pause this mutation.
    networkMode: 'always',
    mutationFn: async (v: { body: SurveyPatch; label: string; force?: boolean }) => {
      const cur = qc.getQueryData<SiteSurvey>(key);
      const queue = () => {
        if (!enqueue({ kind: 'survey-patch', jobId: id, label: v.label, body: v.body, baseEtag: cur ? ETAG(cur) : null })) throw new Error(t('queueFull'));
        return { queued: true as const, survey: cur ? ({ ...cur, ...v.body, checklist: v.body.checklist ?? cur.checklist } as SiteSurvey) : undefined };
      };
      if (typeof navigator !== 'undefined' && !navigator.onLine) return queue();
      try {
        const s = await patch('/site-surveys/{id}', { params: { id }, body: v.body as never, headers: cur && !v.force ? { 'If-Match': ETAG(cur) } : {} });
        return { queued: false as const, survey: s };
      } catch (e) {
        // Lost signal mid-request (navigator.onLine can lie on flaky mobile data): keep the change on the phone.
        if (e instanceof ApiError && e.status === 0) return queue();
        throw e;
      }
    },
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<SiteSurvey>(key);
      if (prev) qc.setQueryData<SiteSurvey>(key, { ...prev, ...v.body, checklist: (v.body.checklist ?? prev.checklist) as SiteSurvey['checklist'] });
      return { prev };
    },
    onSuccess: (r) => {
      if (r.survey) qc.setQueryData(key, r.survey);
      if (r.queued) toast.message(t('queued'));
      else if (!opts.silent) toast.success(t('saved'));
      void qc.invalidateQueries({ queryKey: ['tech', 'jobs'] });
      void qc.invalidateQueries({ queryKey: ['tech', 'job', id] });
    },
    onError: async (e, _v, ctx) => {
      if (ctx?.prev) qc.setQueryData(key, ctx.prev);
      if (e instanceof ApiError && e.status === 412) {
        const server = await get('/site-surveys/{id}', { params: { id } }).catch(() => null);
        opts.onConflict?.(server);
        toast.error(t('conflict'));
        return;
      }
      toast.error(errMsg(e));
    },
  });
}

/** Upload throughput to the gateway (POST /technician/speed-test with a ~2 MB payload). */
export async function measureUploadMbps(bytes = 2 * 1024 * 1024): Promise<number> {
  const payload = 'x'.repeat(bytes);
  const started = performance.now();
  const r = await post('/technician/speed-test', { body: { payload }, timeoutMs: 60_000 });
  const seconds = (performance.now() - started) / 1000;
  const client = (r.received_bytes * 8) / Math.max(seconds, 0.001) / 1e6;
  return Math.round(Math.min(client, r.server_mbps ?? client) * 10) / 10;
}

/** Download throughput (GET /technician/speed-test?bytes=…, binary). Uses fetch directly: the body is not JSON. */
export async function measureDownloadMbps(bytes = 2 * 1024 * 1024): Promise<number> {
  const started = performance.now();
  const res = await fetch(`${API_BASE}/technician/speed-test?bytes=${bytes}`, { cache: 'no-store', credentials: 'same-origin' });
  if (!res.ok) throw new ApiError({ status: res.status, title: res.statusText || 'speed test failed' });
  const buf = await res.arrayBuffer();
  const seconds = (performance.now() - started) / 1000;
  return Math.round(((buf.byteLength * 8) / Math.max(seconds, 0.001) / 1e6) * 10) / 10;
}

/** Jitter estimate: spread of 5 small round trips (ms). */
export async function measureJitterMs(): Promise<number> {
  const rtts: number[] = [];
  for (let i = 0; i < 5; i++) {
    const s = performance.now();
    await fetch(`${API_BASE}/technician/speed-test?bytes=1024`, { cache: 'no-store', credentials: 'same-origin' }).then((r) => r.arrayBuffer());
    rtts.push(performance.now() - s);
  }
  const mean = rtts.reduce((a, b) => a + b, 0) / rtts.length;
  return Math.round(Math.sqrt(rtts.reduce((a, b) => a + (b - mean) ** 2, 0) / rtts.length));
}
