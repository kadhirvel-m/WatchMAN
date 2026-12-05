import { useOutboxRunner } from '@/offline/outboxRuntime';
import { useCompletionRunner } from '@/technician/completion';
import { useQueueRunner } from '@/technician/queueRuntime';

/** Technician mode background work: survey upload queue, outbox and pending job completions. */
export function useTechRuntime(): void {
  useQueueRunner();
  useOutboxRunner();
  useCompletionRunner();
}
