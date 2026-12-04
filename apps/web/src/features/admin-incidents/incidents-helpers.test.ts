import { describe, expect, it } from 'vitest';
import { certInDue, incidentSchema, latestPostmortem } from './incidents-view';
import { validateThresholds } from '../admin-rules/rule-catalog-view';
import { flagSchema, overrideSchema } from '../admin-flags/flags-view';
import { PHRASE, triggerSchema } from '../admin-emergency/emergency-view';

describe('incidents', () => {
  it('computes the CERT-In 6-hour deadline', () => {
    const at = '2026-12-03T10:00:00Z';
    expect(certInDue({ cert_in_reportable: true, cert_in_reported_at: null, detected_at: at } as never)).toBe(Date.parse(at) + 6 * 3_600_000);
    expect(certInDue({ cert_in_reportable: true, cert_in_reported_at: at, detected_at: at } as never)).toBeNull();
    expect(certInDue({ cert_in_reportable: false, detected_at: at } as never)).toBeNull();
  });

  it('picks the latest post-mortem entry', () => {
    const pm = latestPostmortem([
      { at: '2026-12-01T00:00:00Z', data: { type: 'postmortem', sections: { summary: 'old' } } },
      { at: '2026-12-02T00:00:00Z', data: { type: 'postmortem', sections: { summary: 'new', rootCause: 'ISP' } } },
      { at: '2026-12-03T00:00:00Z', data: { type: 'status' } },
    ]);
    expect(pm?.summary).toBe('new');
    expect(pm?.rootCause).toBe('ISP');
    expect(pm?.actions).toBe('');
    expect(latestPostmortem([])).toBeNull();
  });

  it('validates a new incident', () => {
    const ok = { title: 'Shard 1 spool growing', priority: 'p2', description: '', services: [], tenant_ids: [], cert_in_reportable: false };
    expect(incidentSchema.safeParse(ok).success).toBe(true);
    expect(incidentSchema.safeParse({ ...ok, title: 'x' }).success).toBe(false);
  });
});

describe('rules, flags and emergencies', () => {
  const params = [{ key: 'minutes', title: 'Minutes', min: 1, max: 60, unit: 'min' }];
  it('validates thresholds against the rule schema', () => {
    expect(validateThresholds(params, { minutes: '10' })).toEqual({});
    expect(validateThresholds(params, { minutes: '' })).toEqual({ minutes: 'number' });
    expect(validateThresholds(params, { minutes: '0' })).toEqual({ minutes: 'min' });
    expect(validateThresholds(params, { minutes: '90' })).toEqual({ minutes: 'max' });
  });

  it('validates flags and overrides', () => {
    expect(flagSchema.safeParse({ rollout: '25', description: '', expires_at: '' }).success).toBe(true);
    expect(flagSchema.safeParse({ rollout: '140', description: '', expires_at: '' }).success).toBe(false);
    expect(overrideSchema.safeParse({ tenant_id: '', enabled: true, rollout: 100 }).success).toBe(false);
  });

  it('requires a known duration and a real reason for global emergencies', () => {
    expect(triggerSchema.safeParse({ action: 'mute', duration: '60', reason: 'Notifier storm INC-51' }).success).toBe(true);
    expect(triggerSchema.safeParse({ action: 'mute', duration: '45', reason: 'Notifier storm INC-51' }).success).toBe(false);
    expect(triggerSchema.safeParse({ action: 'mute', duration: '60', reason: 'short' }).success).toBe(false);
    expect(PHRASE.lockdown).toBe('LOCKDOWN ALL');
  });
});
