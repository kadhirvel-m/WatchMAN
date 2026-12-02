import type { Problem } from './types';

export type ApiErrorKind =
  | 'network'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'rate_limited'
  | 'bad_request'
  | 'server'
  | 'invalid_response'
  | 'blocked_host'
  | 'aborted';

/** A typed, user-presentable API error. `message` never contains tokens or PII. */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly kind: ApiErrorKind;
  readonly status: number | null;
  readonly problem: Problem | null;
  readonly retryAfterMs: number | null;
  readonly requestId: string | null;

  constructor(
    kind: ApiErrorKind,
    message: string,
    opts: { status?: number | null; problem?: Problem | null; retryAfterMs?: number | null; requestId?: string | null; cause?: unknown } = {},
  ) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.kind = kind;
    this.status = opts.status ?? null;
    this.problem = opts.problem ?? null;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.requestId = opts.requestId ?? null;
  }

  /** Whether retrying the same request may succeed. */
  get retryable(): boolean {
    return this.kind === 'network' || this.kind === 'timeout' || this.kind === 'server' || this.kind === 'rate_limited';
  }

  /** i18n key for a user-facing message. */
  get i18nKey(): string {
    return `errors.${this.kind}`;
  }
}

export function kindForStatus(status: number): ApiErrorKind {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  return 'bad_request';
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}
