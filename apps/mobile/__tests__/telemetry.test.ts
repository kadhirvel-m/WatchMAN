import { maskPhones, scrubSecrets } from '@/lib/mask';
import { alertIdFromNotification } from '@/notifications/push';
import { __setReporterForTests, buildEnvelope, parseDsn, reportError } from '@/telemetry/errorReporter';

describe('Sentry-compatible error reporting', () => {
  afterEach(() => __setReporterForTests({ dsn: undefined }));

  it('is disabled without a DSN', () => {
    const send = jest.fn(async () => undefined);
    __setReporterForTests({ dsn: null, send });
    reportError(new Error('boom'));
    expect(send).not.toHaveBeenCalled();
  });

  it('parses DSNs (SaaS and self-hosted with path prefix)', () => {
    expect(parseDsn('https://abc123@o1.ingest.sentry.io/42')).toEqual({ endpoint: 'https://o1.ingest.sentry.io/api/42/envelope/', publicKey: 'abc123', projectId: '42' });
    expect(parseDsn('https://k@glitchtip.example.in/sentry/7')?.endpoint).toBe('https://glitchtip.example.in/sentry/api/7/envelope/');
    expect(parseDsn('http://k@insecure/1')).toBeNull();
    expect(parseDsn('garbage')).toBeNull();
  });

  it('sends a scrubbed envelope and de-duplicates repeats', () => {
    const send = jest.fn(async () => undefined);
    __setReporterForTests({ dsn: 'https://pub@sentry.example.in/9', send });
    const err = new Error('call to +91 98765 43210 failed with Bearer eyJhbGciOi.abcdefghij.sig token=abc123');
    reportError(err, { where: 'test' });
    reportError(err, { where: 'test' });
    expect(send).toHaveBeenCalledTimes(1);
    const [url, init] = send.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://sentry.example.in/api/9/envelope/');
    const body = String(init.body);
    expect(body).not.toContain('98765');
    expect(body).toContain('***3210');
    expect(body).not.toContain('eyJhbGciOi');
    expect(body).not.toContain('abc123');
    expect((init.headers as Record<string, string>)['X-Sentry-Auth']).toContain('sentry_key=pub');
  });

  it('never throws even if the sender fails', () => {
    __setReporterForTests({ dsn: 'https://pub@sentry.example.in/9', send: () => Promise.reject(new Error('x')) });
    expect(() => reportError('string error')).not.toThrow();
  });

  it('builds a 3-line envelope', () => {
    const env = buildEnvelope(new Error('x'), {}, { endpoint: 'e', publicKey: 'p', projectId: '1' });
    expect(env.split('\n')).toHaveLength(3);
  });
});

describe('PII scrubbing', () => {
  it('masks phone numbers to last 4 digits', () => {
    expect(maskPhones('ring +919876543210 now')).toBe('ring ***3210 now');
    expect(scrubSecrets('password: hunter2')).toBe('password: [redacted]');
  });
});

describe('push payload validation', () => {
  it('accepts only a well-formed alert id', () => {
    expect(alertIdFromNotification({ alert_id: '0193a001-0000-7000-8000-000000000001' })).toBe('0193a001-0000-7000-8000-000000000001');
    expect(alertIdFromNotification({ alert_id: '../../admin' })).toBeNull();
    expect(alertIdFromNotification({ url: 'https://evil' })).toBeNull();
    expect(alertIdFromNotification(null)).toBeNull();
  });
});
