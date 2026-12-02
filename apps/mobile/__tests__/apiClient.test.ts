import { z } from 'zod';

import { ApiClient, type FetchLike } from '@/api/client';
import { ApiError } from '@/api/errors';

const BASE = 'https://api.watchman.test';
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function client(fetchImpl: FetchLike, extra: Partial<ConstructorParameters<typeof ApiClient>[0]> = {}) {
  return new ApiClient({
    baseUrl: BASE,
    hostAllowlist: ['api.watchman.test'],
    fetchImpl,
    getAccessToken: async () => 'tok',
    sleepImpl: async () => undefined,
    ...extra,
  });
}

const Thing = z.object({ id: z.string() });

describe('ApiClient', () => {
  it('sends bearer token, locale and JSON body and validates the response', async () => {
    const f = jest.fn<Promise<Response>, Parameters<FetchLike>>(async () => json(200, { id: 'a' }));
    const c = client(f, { locale: () => 'ta' });
    await expect(c.request('/things', { method: 'POST', body: { x: 1 }, schema: Thing })).resolves.toEqual({ id: 'a' });
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe(`${BASE}/api/v1/things`);
    const h = init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer tok');
    expect(h['Accept-Language']).toBe('ta');
    expect(h['Idempotency-Key']).toMatch(/[0-9a-f-]{36}/);
    expect(init.body).toBe('{"x":1}');
  });

  it('maps RFC 9457 problem+json to a typed ApiError without retrying 4xx', async () => {
    const f = jest.fn(async () => json(403, { type: 'about:blank', title: 'Forbidden', status: 403, detail: 'no' }));
    const err = await client(f).request('/x', { schema: Thing }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).kind).toBe('forbidden');
    expect((err as ApiError).problem?.detail).toBe('no');
    expect((err as ApiError).i18nKey).toBe('errors.forbidden');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('retries GET on 5xx with backoff and succeeds', async () => {
    const f = jest
      .fn<Promise<Response>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(json(503, { title: 'down' }))
      .mockResolvedValueOnce(json(502, { title: 'down' }))
      .mockResolvedValueOnce(json(200, { id: 'ok' }));
    const sleeps: number[] = [];
    const c = client(f, { sleepImpl: async (ms) => void sleeps.push(ms) });
    await expect(c.request('/x', { schema: Thing })).resolves.toEqual({ id: 'ok' });
    expect(f).toHaveBeenCalledTimes(3);
    expect(sleeps).toHaveLength(2);
  });

  it('gives up after maxRetries and reports a server error', async () => {
    const f = jest.fn(async () => json(500, {}));
    const err = (await client(f, { maxRetries: 2 }).request('/x', { schema: Thing }).catch((e: unknown) => e)) as ApiError;
    expect(err.kind).toBe('server');
    expect(f).toHaveBeenCalledTimes(3);
  });

  it('honours Retry-After on 429', async () => {
    const f = jest
      .fn<Promise<Response>, Parameters<FetchLike>>()
      .mockResolvedValueOnce(json(429, { title: 'slow' }, { 'Retry-After': '7' }))
      .mockResolvedValueOnce(json(200, { id: 'ok' }));
    const sleeps: number[] = [];
    await client(f, { sleepImpl: async (ms) => void sleeps.push(ms) }).request('/x', { schema: Thing });
    expect(sleeps).toEqual([7000]);
  });

  it('maps network failures and retries them', async () => {
    const f = jest
      .fn<Promise<Response>, Parameters<FetchLike>>()
      .mockRejectedValueOnce(new TypeError('Network request failed'))
      .mockResolvedValueOnce(json(200, { id: 'ok' }));
    await expect(client(f).request('/x', { schema: Thing })).resolves.toEqual({ id: 'ok' });
  });

  it('times out slow requests', async () => {
    const f: FetchLike = (_u, init) =>
      new Promise((_res, rej) => {
        init.signal?.addEventListener('abort', () => rej(new Error('aborted')));
      });
    const err = (await client(f, { timeoutMs: 20, maxRetries: 0 }).request('/x', { schema: Thing }).catch((e: unknown) => e)) as ApiError;
    expect(err.kind).toBe('timeout');
  });

  it('rejects responses that do not match the schema', async () => {
    const f = jest.fn(async () => json(200, { nope: true }));
    const err = (await client(f).request('/x', { schema: Thing }).catch((e: unknown) => e)) as ApiError;
    expect(err.kind).toBe('invalid_response');
    expect(err.retryable).toBe(false);
  });

  it('refreshes the session once on 401 and retries', async () => {
    let token = 'old';
    const f = jest.fn(async (_u: string, init: RequestInit) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer new' ? json(200, { id: 'ok' }) : json(401, { title: 'expired' }),
    );
    const onUnauthorized = jest.fn(async () => {
      token = 'new';
      return true;
    });
    const c = client(f, { getAccessToken: async () => token, onUnauthorized });
    await expect(c.request('/x', { schema: Thing })).resolves.toEqual({ id: 'ok' });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('surfaces unauthorized when refresh fails (no infinite loop)', async () => {
    const f = jest.fn(async () => json(401, { title: 'expired' }));
    const c = client(f, { onUnauthorized: async () => false });
    const err = (await c.request('/x', { schema: Thing }).catch((e: unknown) => e)) as ApiError;
    expect(err.kind).toBe('unauthorized');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('refuses a base URL that is not https or not allow-listed', () => {
    expect(() => client(jest.fn(), { baseUrl: 'http://api.watchman.test' })).toThrow(/Insecure/);
    expect(() => client(jest.fn(), { baseUrl: 'https://evil.example.com' })).toThrow(/allow-list/);
  });

  it('blocks redirects to a non-allow-listed host', async () => {
    const res = json(200, { id: 'a' });
    Object.defineProperty(res, 'url', { value: 'https://evil.example.com/api/v1/x' });
    const err = (await client(jest.fn(async () => res)).request('/x', { schema: Thing }).catch((e: unknown) => e)) as ApiError;
    expect(err.kind).toBe('blocked_host');
  });

  it('rejects path traversal', () => {
    expect(() => client(jest.fn()).buildUrl('/../admin')).toThrow(ApiError);
  });

  it('encodes query parameters and drops empty values', () => {
    expect(client(jest.fn()).buildUrl('/alerts', { cursor: null, limit: 30, q: 'a&b', site_id: undefined })).toBe(`${BASE}/api/v1/alerts?limit=30&q=a%26b`);
  });
});
