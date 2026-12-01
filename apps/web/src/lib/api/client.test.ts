import { describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { api, ApiError, buildUrl, request, resourceUrl } from './client';
import { server } from '@/test/msw';

describe('API client', () => {
  it('builds URLs skipping empty / "all" filters', () => {
    expect(buildUrl('/alerts', { status: 'open', severity: 'all', q: '', site_id: undefined, limit: 5 })).toBe('/api/v1/alerts?status=open&limit=5');
  });

  it('resourceUrl only serves same-origin BFF paths', () => {
    expect(resourceUrl('/cameras/x/snapshot.jpg')).toBe('/api/v1/cameras/x/snapshot.jpg');
    expect(resourceUrl('https://evil.example/x.jpg')).toBeNull();
    expect(resourceUrl('//evil.example/x.jpg')).toBeNull();
    expect(resourceUrl(null)).toBeNull();
  });

  it('parses RFC 9457 problem+json into ApiError', async () => {
    server.use(http.get('*/api/v1/sites', () => HttpResponse.json({ title: 'forbidden', status: 403, detail: 'nope' }, { status: 403, headers: { 'Content-Type': 'application/problem+json' } })));
    const err = await api.sites().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).isForbidden).toBe(true);
    expect((err as ApiError).message).toBe('nope');
  });

  it('sends an Idempotency-Key on POST', async () => {
    let key: string | null = null;
    server.use(http.post('*/api/v1/things', ({ request: r }) => {
      key = r.headers.get('idempotency-key');
      return HttpResponse.json({ ok: true });
    }));
    await request('/things', { method: 'POST', body: { a: 1 } });
    expect(key).toMatch(/[0-9a-f-]{20,}/);
  });

  it('maps network failures to status 0', async () => {
    server.use(http.get('*/api/v1/sites', () => HttpResponse.error()));
    const err = (await api.sites().catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(0);
  });

  it('times out slow requests', async () => {
    server.use(http.get('*/api/v1/slow', async () => {
      await new Promise((r) => setTimeout(r, 200));
      return HttpResponse.json({});
    }));
    const err = (await request('/slow', { timeoutMs: 20 }).catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(0);
    expect(err.problem.title).toBe('timeout');
  });
});
