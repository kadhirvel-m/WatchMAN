import { describe, expect, it } from 'vitest';
import type { IntegrationRun } from '@/lib/api/types';
import {
  apiKeyFormSchema, apiKeyState, autoMap, connectorHealth, connectorSchema, cronToSchedule, exceptionIssues, isKeyScopeAllowed, isRetryable,
  mappingIssues, newSigningSecret, parseCsv, readMapping, runsByDay, scheduleToCron, splitCidrs, targetFields, validCidr, webhookFormSchema,
} from './model';

const DAY = 86_400_000;

describe('connector schedules', () => {
  it('round-trips the preset schedules and buckets unknown cron strings', () => {
    for (const s of ['manual', 'every15', 'hourly', 'daily'] as const) expect(cronToSchedule(scheduleToCron(s))).toBe(s);
    expect(cronToSchedule('*/5 * * * *')).toBe('every15');
    expect(cronToSchedule('0 */2 * * *')).toBe('hourly');
    expect(cronToSchedule('15 3 * * *')).toBe('daily');
    expect(cronToSchedule(null)).toBe('manual');
  });
});

describe('CSV sample and field mapping', () => {
  it('parses quoted cells, escaped quotes and CRLF line endings', () => {
    const { headers, rows } = parseCsv('Bill No,Bill Date,Amount,Salesman\r\n"LJ/24/0193","2026-11-30 18:42","1,84,500","Priya ""P"" S"\r\n\r\nLJ/24/0194,2026-11-30,9200,E-0042\n');
    expect(headers).toEqual(['Bill No', 'Bill Date', 'Amount', 'Salesman']);
    expect(rows).toEqual([['LJ/24/0193', '2026-11-30 18:42', '1,84,500', 'Priya "P" S'], ['LJ/24/0194', '2026-11-30', '9200', 'E-0042']]);
  });

  it('caps the preview rows', () => {
    const text = ['a,b', ...Array.from({ length: 80 }, (_, i) => `${i},x`)].join('\n');
    expect(parseCsv(text, 10).rows).toHaveLength(10);
  });

  it('auto-maps ERP headers through synonyms without reusing a column', () => {
    const fields = targetFields('jewellery_erp');
    const m = autoMap(fields, ['Bill No', 'Bill Date', 'Amount', 'Salesman', 'Mobile']);
    expect(m).toMatchObject({ bill_no: 'Bill No', bill_at: 'Bill Date', amount: 'Amount', staff_code: 'Salesman', customer_phone: 'Mobile' });
    expect(new Set(Object.values(m)).size).toBe(Object.values(m).length);
  });

  it('flags missing required targets, duplicate sources and columns not in the sample', () => {
    const fields = targetFields('logistics_erp');
    const issues = mappingIssues(fields, { lr_no: 'LR', vehicle_no: 'LR', origin: 'From' }, ['LR', 'Vehicle']);
    expect(issues).toEqual(expect.arrayContaining([
      { field: 'vehicle_no', code: 'duplicate' },
      { field: 'trip_at', code: 'required' },
      { field: 'origin', code: 'missingColumn' },
    ]));
  });

  it('device connectors use their provider field set; unknown kinds fall back to generic', () => {
    expect(targetFields('custom_api', 'weighbridge').map((f) => f.key)).toContain('gross_kg');
    expect(targetFields('nope').map((f) => f.key)).toEqual(['external_id', 'occurred_at']);
    expect(readMapping({ a: 'x', b: '', c: 3 })).toEqual({ a: 'x' });
  });
});

describe('runs', () => {
  const now = Date.parse('2026-12-03T06:30:00Z');
  const run = (status: string, ago: number, extra: Partial<IntegrationRun> = {}) => ({ id: `r${ago}`, integration_id: 'i1', status, started_at: new Date(now - ago).toISOString(), ...extra }) as IntegrationRun;

  it('groups runs per IST day by outcome and ignores older ones', () => {
    const days = runsByDay([run('succeeded', 1000), run('failed', 2000), run('partial', DAY + 1000), run('succeeded', 30 * DAY)], 7, now);
    expect(days).toHaveLength(7);
    expect(days[6]).toMatchObject({ succeeded: 1, failed: 1 });
    expect(days[5]).toMatchObject({ partial: 1 });
    expect(days.reduce((s, d) => s + d.succeeded + d.partial + d.failed, 0)).toBe(3);
  });

  it('only failed or partial runs with a stored source can be retried', () => {
    expect(isRetryable({ status: 'failed', source_file_key: 'k' })).toBe(true);
    expect(isRetryable({ status: 'failed', source_file_key: null })).toBe(false);
    expect(isRetryable({ status: 'succeeded', source_file_key: 'k' })).toBe(false);
  });

  it('derives connector health from status and the latest run', () => {
    const it = { id: 'i1', status: 'active', last_success_at: null, last_error: null } as never;
    expect(connectorHealth(it)).toBe('never');
    expect(connectorHealth(it, run('partial', 1))).toBe('partial');
    expect(connectorHealth({ ...(it as object), status: 'paused' } as never)).toBe('paused');
  });
});

describe('API keys', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  it('reports lifecycle state', () => {
    expect(apiKeyState({ revoked_at: '2026-01-01T00:00:00Z', expires_at: null }, now)).toBe('revoked');
    expect(apiKeyState({ revoked_at: null, expires_at: new Date(now - 1).toISOString() }, now)).toBe('expired');
    expect(apiKeyState({ revoked_at: null, expires_at: new Date(now + 9 * DAY).toISOString() }, now)).toBe('expiring');
    expect(apiKeyState({ revoked_at: null, expires_at: new Date(now + 90 * DAY).toISOString() }, now)).toBe('active');
  });

  it('validates CIDR allow-lists', () => {
    expect(validCidr('203.0.113.0/28')).toBe(true);
    expect(validCidr('2001:db8::/48')).toBe(true);
    expect(validCidr('203.0.113.7')).toBe(false);
    expect(validCidr('300.0.0.1/24')).toBe(false);
    expect(validCidr('10.0.0.0/4')).toBe(false);
    expect(splitCidrs(' 1.2.3.0/24,\n5.6.7.0/24 ')).toEqual(['1.2.3.0/24', '5.6.7.0/24']);
  });

  it('never allows platform or destructive scopes on a key', () => {
    expect(isKeyScopeAllowed('alert:read')).toBe(true);
    expect(isKeyScopeAllowed('platform:ops')).toBe(false);
    expect(isKeyScopeAllowed('member:manage')).toBe(false);
  });

  it('form schema returns message keys', () => {
    const r = apiKeyFormSchema.safeParse({ name: 'ab', scopes: [], expires_in_days: 400, cidrs: 'bad', site_ids: [] });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.message).sort()).toEqual(['cidr', 'nameShort', 'scopes', 'ttl']);
  });
});

describe('connector and webhook forms', () => {
  const base = { kind: 'jewellery_erp' as const, provider: '', name: 'Billing ERP', site_id: '', schedule: 'hourly' as const, base_url: '', gstin: '', username: '', password: '', api_key: '' };
  it('requires an https endpoint for ERP connectors, a GSTIN for e-way bills and manual CSV imports', () => {
    expect(connectorSchema.safeParse(base).error?.issues[0]?.message).toBe('urlRequired');
    expect(connectorSchema.safeParse({ ...base, base_url: 'ftp://x' }).error?.issues[0]?.message).toBe('url');
    expect(connectorSchema.safeParse({ ...base, base_url: 'https://erp.lakshmijewellers.in' }).success).toBe(true);
    expect(connectorSchema.safeParse({ ...base, kind: 'eway_bill', gstin: '33AABCK1234L1Z' }).error?.issues[0]?.message).toBe('gstin');
    expect(connectorSchema.safeParse({ ...base, kind: 'eway_bill', gstin: '33AABCK1234L1Z5' }).success).toBe(true);
    expect(connectorSchema.safeParse({ ...base, kind: 'csv_import' }).error?.issues[0]?.message).toBe('csvManual');
  });

  it('webhooks must be public https endpoints with at least one event', () => {
    const ok = { name: 'Dispatch', url: 'https://dispatch.kaveri-logistics.in/hook', events: ['alert.raised'] };
    expect(webhookFormSchema.safeParse(ok).success).toBe(true);
    expect(webhookFormSchema.safeParse({ ...ok, url: 'http://dispatch.kaveri-logistics.in' }).error?.issues[0]?.message).toBe('https');
    expect(webhookFormSchema.safeParse({ ...ok, url: 'https://192.168.1.4/x' }).error?.issues[0]?.message).toBe('publicHost');
    expect(webhookFormSchema.safeParse({ ...ok, events: [] }).error?.issues[0]?.message).toBe('events');
  });

  it('signing secrets are random whsec_ strings', () => {
    const a = newSigningSecret();
    expect(a).toMatch(/^whsec_[0-9a-f]{48}$/);
    expect(newSigningSecret()).not.toBe(a);
  });
});

describe('billing exception rules', () => {
  it('validates enabled thresholds only', () => {
    expect(exceptionIssues([
      { key: 'a', kind: 'discount_over', enabled: true, threshold: 150 },
      { key: 'b', kind: 'amount_over', enabled: true, threshold: null },
      { key: 'c', kind: 'amount_over', enabled: false, threshold: 1 },
      { key: 'd', kind: 'void', enabled: true, threshold: null },
    ])).toEqual({ a: 'range', b: 'required' });
  });
});
