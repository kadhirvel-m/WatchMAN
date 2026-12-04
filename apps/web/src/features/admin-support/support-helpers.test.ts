import { describe, expect, it } from 'vitest';
import { replySchema, slaState } from './support-desk';
import { dispositionSchema, sortQueue } from './operator-console';
import { PII_RE, PLATE_RE } from './crime-moderation';
import { policySchema } from '../admin-audit/retention-view';
import { actionGroup, SENSITIVE } from '../admin-audit/audit-view';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString();

describe('support desk', () => {
  it('derives SLA state only for open tickets', () => {
    expect(slaState({ status: 'open', sla_due_at: iso(NOW - 1) }, NOW)).toBe('breached');
    expect(slaState({ status: 'pending_internal', sla_due_at: iso(NOW + 3_600_000) }, NOW)).toBe('soon');
    expect(slaState({ status: 'open', sla_due_at: iso(NOW + 5 * 3_600_000) }, NOW)).toBe('ok');
    expect(slaState({ status: 'resolved', sla_due_at: iso(NOW - 1) }, NOW)).toBe('none');
    expect(slaState({ status: 'open', sla_due_at: null }, NOW)).toBe('none');
  });

  it('validates replies', () => {
    expect(replySchema.safeParse({ body: ' ', internal: false }).success).toBe(false);
    expect(replySchema.safeParse({ body: 'Technician booked for 4 PM', internal: true }).success).toBe(true);
  });
});

describe('operator console', () => {
  const item = (id: string, status: string, priority: number, sla: number) => ({ id, status, priority, sla_due_at: iso(sla) }) as never;
  it('sorts waiting items by priority then SLA, handled last', () => {
    const out = sortQueue([item('done', 'done', 1, NOW), item('p2', 'waiting', 2, NOW), item('p1late', 'waiting', 1, NOW + 60_000), item('p1', 'waiting', 1, NOW)]);
    expect(out.map((x: { id: string }) => x.id)).toEqual(['p1', 'p1late', 'p2', 'done']);
  });
  it('needs an outcome, and a note for police calls', () => {
    expect(dispositionSchema.safeParse({ note: '', talk_down: false, called_customer: false }).success).toBe(false);
    expect(dispositionSchema.safeParse({ code: 'real_police_called', note: '', talk_down: false, called_customer: true }).error?.issues[0]?.message).toBe('noteRequired');
    expect(dispositionSchema.safeParse({ code: 'false_alarm', note: '', talk_down: false, called_customer: false }).success).toBe(true);
  });
});

describe('crime moderation', () => {
  it('recognises Indian plates and personal data', () => {
    expect(PLATE_RE.test('TN 09 AK 2231')).toBe(true);
    expect(PLATE_RE.test('TN09AK2231')).toBe(true);
    expect(PLATE_RE.test('22 BH 1234 AA')).toBe(true);
    expect(PLATE_RE.test('PULSAR')).toBe(false);
    expect(PII_RE.test('call him on 9876543210')).toBe(true);
    expect(PII_RE.test('mail x@y.in')).toBe(true);
    expect(PII_RE.test('Two men on a black Pulsar')).toBe(false);
  });
});

describe('audit and retention', () => {
  it('flags sensitive actions', () => {
    expect(SENSITIVE.test('support.impersonation.start')).toBe(true);
    expect(SENSITIVE.test('emergency.trigger')).toBe(true);
    expect(SENSITIVE.test('retention_policy.delete')).toBe(true);
    expect(SENSITIVE.test('alert.ack')).toBe(false);
    expect(actionGroup('camera.live_view')).toBe('camera');
  });
  it('keeps audit logs at least 365 days', () => {
    expect(policySchema.safeParse({ data_class: 'audit_logs', tenant_id: '', days: '200', action: 'delete' }).error?.issues[0]?.message).toBe('floor');
    expect(policySchema.safeParse({ data_class: 'audit_logs', tenant_id: '', days: '400', action: 'delete' }).success).toBe(true);
    expect(policySchema.safeParse({ data_class: 'clips', tenant_id: '', days: '0', action: 'delete' }).success).toBe(false);
    expect(policySchema.safeParse({ data_class: 'clips', tenant_id: '', days: '4000', action: 'delete' }).success).toBe(false);
  });
});
