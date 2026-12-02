/**
 * Typed HTTP client for gateway /api/v1.
 *
 * - Base URL host must be on the allow-list (checked at construction and on every request).
 * - Timeouts via AbortController; retries with exponential backoff + jitter for
 *   idempotent requests (GET, or POST carrying an Idempotency-Key) on network /
 *   timeout / 5xx / 429 (honours Retry-After).
 * - 401: asks the auth layer to refresh once, then retries once.
 * - Errors are RFC 9457 problem+json mapped to ApiError. Responses are validated with Zod.
 */
import type { z } from 'zod';

import { assertAllowedUrl, ConfigError } from '@/config/env';
import { backoffMs, sleep } from '@/lib/sleep';
import { newId } from '@/lib/id';

import { ApiError, kindForStatus } from './errors';
import { Problem } from './types';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export type ApiClientOptions = {
  baseUrl: string;
  hostAllowlist: readonly string[];
  fetchImpl?: FetchLike;
  getAccessToken: () => Promise<string | null>;
  /** Called on 401; return true if a fresh token is now available. */
  onUnauthorized?: () => Promise<boolean>;
  timeoutMs?: number;
  maxRetries?: number;
  allowLocalHttp?: boolean;
  locale?: () => string;
  /** Active tenant (RESOLUTIONS v1.1 R7: `X-WM-Tenant-Id` header). */
  tenantId?: () => string | null;
  userAgent?: string;
  /** Injected for tests. */
  sleepImpl?: (ms: number) => Promise<void>;
};

export type RequestOptions<S extends z.ZodTypeAny | undefined> = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  form?: FormData;
  schema?: S;
  /** Explicit idempotency key; POST/PUT/PATCH get one automatically. */
  idempotencyKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  retries?: number;
};

type Result<S> = S extends z.ZodTypeAny ? z.infer<S> : void;

const SAFE_METHODS = new Set(['GET', 'DELETE', 'PUT']);

export class ApiClient {
  private readonly baseUrl: string;
  private readonly opts: ApiClientOptions;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: ApiClientOptions) {
    this.opts = opts;
    const base = opts.baseUrl.replace(/\/+$/, '');
    assertAllowedUrl(base, opts.hostAllowlist, { allowLocalHttp: opts.allowLocalHttp ?? false });
    this.baseUrl = base;
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sleep = opts.sleepImpl ?? sleep;
  }

  buildUrl(path: string, query?: RequestOptions<undefined>['query']): string {
    if (!path.startsWith('/')) throw new ApiError('bad_request', 'Path must start with /');
    if (path.includes('..') || path.includes('//')) throw new ApiError('bad_request', 'Invalid path');
    const qs = Object.entries(query ?? {})
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
      .join('&');
    const url = `${this.baseUrl}/api/v1${path}${qs ? `?${qs}` : ''}`;
    try {
      assertAllowedUrl(url, this.opts.hostAllowlist, { allowLocalHttp: this.opts.allowLocalHttp ?? false });
    } catch (e) {
      throw new ApiError('blocked_host', 'Request host is not allowed', { cause: e });
    }
    return url;
  }

  async request<S extends z.ZodTypeAny | undefined = undefined>(path: string, ro: RequestOptions<S> = {}): Promise<Result<S>> {
    const method = ro.method ?? 'GET';
    const url = this.buildUrl(path, ro.query);
    const idempotencyKey = ro.idempotencyKey ?? (method === 'POST' || method === 'PATCH' ? newId() : undefined);
    const canRetry = SAFE_METHODS.has(method) || idempotencyKey !== undefined;
    const maxRetries = canRetry ? (ro.retries ?? this.opts.maxRetries ?? 2) : 0;

    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.once(url, method, ro, idempotencyKey);
        return await this.parse(res, ro.schema);
      } catch (err) {
        if (!(err instanceof ApiError)) throw err;
        if (err.kind === 'unauthorized' && !refreshed && this.opts.onUnauthorized) {
          refreshed = true;
          if (await this.opts.onUnauthorized()) {
            attempt--; // a refresh-retry does not consume a retry budget slot
            continue;
          }
        }
        if (!err.retryable || attempt >= maxRetries || ro.signal?.aborted) throw err;
        const wait = err.retryAfterMs ?? backoffMs(attempt);
        await this.sleep(Math.min(wait, 30_000));
      }
    }
  }

  private async once(url: string, method: string, ro: RequestOptions<z.ZodTypeAny | undefined>, idem?: string): Promise<Response> {
    const controller = new AbortController();
    const timeoutMs = ro.timeoutMs ?? this.opts.timeoutMs ?? 15_000;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    ro.signal?.addEventListener('abort', onAbort);

    const headers: Record<string, string> = { Accept: 'application/json, application/problem+json' };
    const token = await this.opts.getAccessToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (idem) headers['Idempotency-Key'] = idem;
    const locale = this.opts.locale?.();
    if (locale) headers['Accept-Language'] = locale;
    const tenant = this.opts.tenantId?.();
    if (tenant) headers['X-WM-Tenant-Id'] = tenant;
    if (this.opts.userAgent) headers['X-WM-Client'] = this.opts.userAgent;
    headers['X-Request-Id'] = newId();

    let body: BodyInit | undefined;
    if (ro.form) {
      body = ro.form;
    } else if (ro.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(ro.body);
    }

    try {
      const res = await this.fetchImpl(url, { method, headers, body, signal: controller.signal, credentials: 'omit' });
      // Never follow a redirect to a non-allow-listed host.
      if (res.url && res.url !== url) {
        try {
          assertAllowedUrl(res.url, this.opts.hostAllowlist, { allowLocalHttp: this.opts.allowLocalHttp ?? false });
        } catch (e) {
          throw new ApiError('blocked_host', 'Redirected to a host that is not allowed', { cause: e });
        }
      }
      return res;
    } catch (e) {
      if (e instanceof ApiError) throw e;
      if (e instanceof ConfigError) throw new ApiError('blocked_host', e.message, { cause: e });
      if (timedOut) throw new ApiError('timeout', 'Request timed out', { cause: e });
      if (ro.signal?.aborted) throw new ApiError('aborted', 'Request cancelled', { cause: e });
      throw new ApiError('network', 'Network request failed', { cause: e });
    } finally {
      clearTimeout(timer);
      ro.signal?.removeEventListener('abort', onAbort);
    }
  }

  private async parse<S extends z.ZodTypeAny | undefined>(res: Response, schema: S | undefined): Promise<Result<S>> {
    const requestId = res.headers.get('x-request-id');
    if (!res.ok) {
      let problem: Problem | null = null;
      try {
        const parsed = Problem.safeParse(await res.json());
        problem = parsed.success ? parsed.data : null;
      } catch {
        problem = null;
      }
      const retryAfter = res.headers.get('retry-after');
      const retryAfterMs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : null;
      throw new ApiError(kindForStatus(res.status), problem?.title ?? `HTTP ${res.status}`, {
        status: res.status,
        problem,
        retryAfterMs,
        requestId,
      });
    }
    if (!schema) return undefined as Result<S>;
    let json: unknown;
    try {
      json = res.status === 204 ? null : await res.json();
    } catch (e) {
      throw new ApiError('invalid_response', 'Response was not valid JSON', { status: res.status, cause: e, requestId });
    }
    const parsed = schema.safeParse(json);
    if (!parsed.success) {
      throw new ApiError('invalid_response', 'Response did not match the expected schema', {
        status: res.status,
        cause: parsed.error,
        requestId,
      });
    }
    return parsed.data as Result<S>;
  }
}
