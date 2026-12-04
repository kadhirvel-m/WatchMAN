/**
 * Face-enrolment rejection reasons and job errors — the single enum of contracts/schemas/face.enrol.result.json,
 * as surfaced by POST /staff/{id}/face-templates (pre-checks) and GET /staff/{id}/face-templates/jobs/{job_id}
 * (vision-worker results). face-reasons.test.ts keeps these lists, the contract and the en/ta messages in step.
 */
import type { ResponseOf } from '@/lib/api/types';

export type FaceJob = ResponseOf<'/staff/{id}/face-templates/jobs/{job_id}', 'get'>;
export type FaceReason = FaceJob['rejected'][number]['reason'];
export type FaceJobError = NonNullable<FaceJob['error']>;
export type FaceJobStatus = FaceJob['status'];

export const FACE_REJECTION_REASONS = [
  'no_face', 'multiple_faces', 'face_too_small', 'low_confidence', 'blurry', 'low_quality', 'too_large', 'unsupported_type', 'photo_missing',
] as const satisfies readonly FaceReason[];
export const FACE_JOB_ERRORS = [
  'consent_inactive', 'no_usable_face', 'face_models_unavailable', 'encryption_key_unavailable', 'photo_download_failed',
] as const satisfies readonly FaceJobError[];

/** Poll while the worker has not finished. */
export const isFaceJobPending = (status: FaceJobStatus | undefined) => status === 'queued' || status === 'processing';

/** Per-photo reasons: POST pre-check rejections first, then the worker's, keyed by upload index. */
export function mergeRejections(...lists: (readonly { index: number; reason: FaceReason }[] | undefined)[]): Map<number, FaceReason> {
  const out = new Map<number, FaceReason>();
  for (const list of lists) for (const r of list ?? []) if (!out.has(r.index)) out.set(r.index, r.reason);
  return out;
}
