/**
 * Per-job technician progress kept on the device (works with no signal): step completion,
 * install checklist, parts used, zone sketches, placement results, signature, bandwidth and
 * whether the completion report is still waiting to upload.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export type Pt = { x: number; y: number };
export type JobProgress = {
  steps: Record<string, boolean>;
  checklist: Record<string, boolean>;
  parts: Record<string, number>;
  zones: Record<string, Pt[]>;
  scores: Record<string, 'pass' | 'warn' | 'fail'>;
  signature: string | null;
  signedBy: string;
  uploadMbps: number | null;
  completion: 'none' | 'pending' | 'done';
};

export const STEP_KEYS = ['survey', 'bandwidth', 'install', 'commission', 'recorder', 'parts', 'signature'] as const;
export type StepKey = (typeof STEP_KEYS)[number];

const empty = (): JobProgress => ({ steps: {}, checklist: {}, parts: {}, zones: {}, scores: {}, signature: null, signedBy: '', uploadMbps: null, completion: 'none' });

type State = {
  jobs: Record<string, JobProgress>;
  update: (jobId: string, fn: (p: JobProgress) => Partial<JobProgress>) => void;
  reset: (jobId: string) => void;
};

export const useJobStore = create<State>()(
  persist(
    (set) => ({
      jobs: {},
      update: (jobId, fn) => set((s) => {
        const cur = s.jobs[jobId] ?? empty();
        return { jobs: { ...s.jobs, [jobId]: { ...cur, ...fn(cur) } } };
      }),
      reset: (jobId) => set((s) => ({ jobs: { ...s.jobs, [jobId]: empty() } })),
    }),
    { name: 'wm.tech.jobs.v1', storage: createJSONStorage(() => AsyncStorage), partialize: (s) => ({ jobs: s.jobs }) },
  ),
);

export function useJobProgress(jobId: string): [JobProgress, (fn: (p: JobProgress) => Partial<JobProgress>) => void] {
  const p = useJobStore((s) => s.jobs[jobId]) ?? EMPTY;
  const update = useJobStore((s) => s.update);
  return [p, (fn) => update(jobId, fn)];
}
const EMPTY = empty();
