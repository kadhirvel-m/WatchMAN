import { describe, expect, it } from 'vitest';
import { backlogTone, bytes, deliveryStats, DLQ_PREFIX_RE, shardOf, utilTone } from './ops-data';
import { maintenanceSchema, toLocalInput, windowState } from './maintenance-view';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const H = 3_600_000;

describe('ops helpers', () => {
  it('assigns cameras to stable shards', () => {
    const id = '00000000-0000-4000-8004-000000000001';
    expect(shardOf(id, 3)).toBe(shardOf(id, 3));
    expect(shardOf(id, 3)).toBeGreaterThanOrEqual(0);
    expect(shardOf(id, 3)).toBeLessThan(3);
    expect(shardOf(id, 0)).toBe(0);
    const spread = new Set(Array.from({ length: 30 }, (_, i) => shardOf(`cam-${i}`, 3)));
    expect(spread.size).toBe(3);
  });

  it('maps utilisation and backlog to tones', () => {
    expect(utilTone(null)).toBe('neutral');
    expect(utilTone(50)).toBe('success');
    expect(utilTone(75)).toBe('warning');
    expect(utilTone(91.2)).toBe('danger');
    expect(backlogTone(10)).toBe('neutral');
    expect(backlogTone(600)).toBe('warning');
    expect(backlogTone(6000)).toBe('danger');
  });

  it('summarises deliveries per channel and formats bytes', () => {
    const s = deliveryStats([{ channel: 'whatsapp', status: 'delivered' }, { channel: 'whatsapp', status: 'failed' }, { channel: 'push', status: 'read' }, { channel: 'whatsapp', status: 'queued' }]);
    expect(s[0]).toEqual({ channel: 'whatsapp', total: 3, delivered: 1, failed: 1 });
    expect(s[1]).toEqual({ channel: 'push', total: 1, delivered: 1, failed: 0 });
    expect(bytes(null)).toBe('—');
    expect(bytes(512)).toBe('512 B');
    expect(bytes(5 * 1024 * 1024)).toMatch(/MiB/);
  });

  it('only accepts wm.* subject prefixes for replay', () => {
    expect(DLQ_PREFIX_RE.test('wm.alerts.raise')).toBe(true);
    expect(DLQ_PREFIX_RE.test('alerts.raise')).toBe(false);
    expect(DLQ_PREFIX_RE.test('wm.alerts.*')).toBe(false);
  });
});

describe('maintenance windows', () => {
  it('derives the window state', () => {
    const iso = (ms: number) => new Date(ms).toISOString();
    expect(windowState({ starts_at: iso(NOW - H), ends_at: iso(NOW + H), cancelled_at: null }, NOW)).toBe('live');
    expect(windowState({ starts_at: iso(NOW + H), ends_at: iso(NOW + 2 * H), cancelled_at: null }, NOW)).toBe('upcoming');
    expect(windowState({ starts_at: iso(NOW - 2 * H), ends_at: iso(NOW - H), cancelled_at: null }, NOW)).toBe('ended');
    expect(windowState({ starts_at: iso(NOW + H), ends_at: iso(NOW + 2 * H), cancelled_at: iso(NOW) }, NOW)).toBe('cancelled');
    expect(windowState({ starts_at: iso(NOW + H), ends_at: iso(NOW + H), cancelled_at: null }, NOW)).toBe('cancelled');
  });

  it('validates tenant, range, 72-hour limit and reason', () => {
    const base = { tenant_id: 't', site_id: '', starts_at: '2026-12-04T10:00', ends_at: '2026-12-04T12:00', reason: 'DVR swap by dealer', allow_critical: true };
    expect(maintenanceSchema.safeParse(base).success).toBe(true);
    const msg = (v: object) => maintenanceSchema.safeParse({ ...base, ...v }).error?.issues[0]?.message;
    expect(msg({ tenant_id: '' })).toBe('tenant');
    expect(msg({ ends_at: '2026-12-04T09:00' })).toBe('range');
    expect(msg({ ends_at: '2026-12-07T11:00' })).toBe('maxWindow');
    expect(msg({ reason: 'abc' })).toBe('reason');
    expect(toLocalInput(new Date())).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });
});
