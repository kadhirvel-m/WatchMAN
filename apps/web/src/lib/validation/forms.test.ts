import { describe, expect, it } from 'vitest';
import { normaliseIndianPhone, passwordLoginSchema, phoneStartSchema, phoneVerifySchema, safeNext, magicLinkSchema } from './auth';
import { credentialsStep, hostStep, isValidHost, namingStep } from '@/features/cameras/dvr-schema';
import { buildRuleConfigSchema, defaultParams, paramValidator } from '@/features/rules/rule-schema';
import { notificationSchema } from '@/features/notifications/schema';
import { apiKeySchema, checkCsvFile, ewaySchema, webhookSchema } from '@/features/integrations/schemas';
import { dataRequestSchema, retentionSchema } from '@/features/privacy/privacy-view';
import { buildConfirmSchema } from '@/components/common/confirm-dialog';
import { onboardSchema } from '@/features/dealer/dealer-views';
import { maintenanceSchema, moveInChain } from '@/features/admin/ops';
import { consentSchema, staffSchema } from '@/features/staff/staff-view';
import { eventSearchSchema } from '@/features/events/events-view';
import { inviteSchema } from '@/features/users/users-view';
import { sanitizeCustomRolePermissions } from '@/features/users/matrix';
import { surveyResultSchema, uploadSufficient } from '@/features/tech/tech-views';
import { siteSchema } from '@/features/sites/sites-view';
import { RULE_DEFINITIONS, createMockDb } from '@/mocks/fixtures';

const SITE = '00000000-0000-4000-8003-000000000001';

describe('auth form validation', () => {
  it('normalises Indian mobile numbers to E.164', () => {
    expect(normaliseIndianPhone('98765 43210')).toBe('+919876543210');
    expect(normaliseIndianPhone('+91-98765-43210')).toBe('+919876543210');
    expect(normaliseIndianPhone('09876543210')).toBe('+919876543210');
    expect(normaliseIndianPhone('5876543210')).toBeNull();
    expect(normaliseIndianPhone('+1 415 555 0100')).toBeNull();
  });
  it('validates password login', () => {
    expect(passwordLoginSchema.safeParse({ email: ' Owner@Shop.IN ', password: 'longenough' }).data?.email).toBe('owner@shop.in');
    expect(passwordLoginSchema.safeParse({ email: 'not-an-email', password: 'longenough' }).success).toBe(false);
    expect(passwordLoginSchema.safeParse({ email: 'a@b.in', password: 'short' }).success).toBe(false);
    expect(magicLinkSchema.safeParse({ email: 'a@b.in' }).success).toBe(true);
  });
  it('validates phone OTP flow', () => {
    expect(phoneStartSchema.safeParse({ phone: '9876543210' }).data?.phone).toBe('+919876543210');
    expect(phoneVerifySchema.safeParse({ phone: '9876543210', token: '12345' }).success).toBe(false);
    expect(phoneVerifySchema.safeParse({ phone: '9876543210', token: '123456' }).success).toBe(true);
  });
  it('safeNext blocks open redirects', () => {
    expect(safeNext('/alerts?x=1')).toBe('/alerts?x=1');
    for (const bad of ['https://evil.com', '//evil.com', '/\\evil.com', 'javascript:alert(1)', '/login', '/a\r\nSet-Cookie: x', null, undefined]) expect(safeNext(bad as string)).toBe('/');
  });
});

describe('DVR wizard validation', () => {
  it('accepts IPv4 and hostnames, rejects junk', () => {
    for (const ok of ['10.8.0.11', 'dvr.lakshmi.local', 'shop-1.example.in']) expect(isValidHost(ok)).toBe(true);
    for (const bad of ['999.1.1.1', '10.0.0', 'http://x', 'bad host', '-a.com', '']) expect(isValidHost(bad)).toBe(false);
  });
  it('validates host step (site uuid, port range)', () => {
    expect(hostStep.safeParse({ site_id: SITE, host: '10.8.0.11', port: '554' }).success).toBe(true);
    expect(hostStep.safeParse({ site_id: 'x', host: '10.8.0.11', port: 554 }).success).toBe(false);
    expect(hostStep.safeParse({ site_id: SITE, host: '10.8.0.11', port: 70000 }).success).toBe(false);
  });
  it('requires credentials', () => {
    expect(credentialsStep.safeParse({ username: '', password: 'x' }).success).toBe(false);
  });
  it('naming: at least one channel and unique names among included channels', () => {
    expect(namingStep.safeParse({ cameras: [{ channel: 1, name: 'A', include: false }] }).success).toBe(false);
    const dup = namingStep.safeParse({ cameras: [{ channel: 1, name: 'Door', include: true }, { channel: 2, name: 'door ', include: true }] });
    expect(dup.success).toBe(false);
    expect(dup.error?.issues.some((i) => i.message === 'duplicate')).toBe(true);
    expect(namingStep.safeParse({ cameras: [{ channel: 1, name: 'Door', include: true }, { channel: 2, name: '', include: false }] }).success).toBe(true);
  });
});

describe('rule configuration validation (from rule_definitions schema)', () => {
  const tray = RULE_DEFINITIONS.find((d) => d.id === 'jewellery.counter.tray_out_too_long')!;
  const base = { enabled: true, severity: 'high', params: defaultParams(tray), schedule: { mode: 'always', days: [1], start: '10:00', end: '21:00' }, cooldown_s: 600, verification: 'ai', camera_ids: ['c1'] };
  it('builds param validators with min/max/integer', () => {
    const v = paramValidator(tray.params_schema.properties.max_minutes!, true);
    expect(v.safeParse('10').success).toBe(true);
    expect(v.safeParse(0).success).toBe(false);
    expect(v.safeParse(121).success).toBe(false);
    expect(v.safeParse(2.5).success).toBe(false);
  });
  it('accepts defaults and rejects out-of-range thresholds', () => {
    const s = buildRuleConfigSchema(tray);
    expect(s.safeParse(base).success).toBe(true);
    expect(s.safeParse({ ...base, params: { max_minutes: 500 } }).success).toBe(false);
  });
  it('requires AI verification for high/critical rules that need it', () => {
    const r = buildRuleConfigSchema(tray).safeParse({ ...base, verification: 'none' });
    expect(r.error?.issues[0]?.message).toBe('verificationRequired');
  });
  it('custom schedules need days and distinct times; cameras required', () => {
    const s = buildRuleConfigSchema(tray);
    expect(s.safeParse({ ...base, schedule: { mode: 'custom', days: [], start: '10:00', end: '11:00' } }).success).toBe(false);
    expect(s.safeParse({ ...base, schedule: { mode: 'custom', days: [1], start: '10:00', end: '10:00' } }).success).toBe(false);
    expect(s.safeParse({ ...base, schedule: { mode: 'custom', days: [1], start: '25:00', end: '10:00' } }).success).toBe(false);
    expect(s.safeParse({ ...base, camera_ids: [] }).success).toBe(false);
  });
  it('every fixture rule definition produces a schema that accepts its own defaults', () => {
    for (const d of RULE_DEFINITIONS) {
      expect(buildRuleConfigSchema(d).safeParse({ ...base, severity: d.default_severity, verification: d.requires_verification ? 'ai' : 'none', params: defaultParams(d) }).success, d.id).toBe(true);
    }
  });
});

describe('notification settings validation (N03/N04)', () => {
  const valid = structuredClone(createMockDb().notifications);
  it('accepts the fixture settings', () => expect(notificationSchema.safeParse(valid).success).toBe(true));
  it('first level must be immediate and levels strictly increasing', () => {
    const bad = structuredClone(valid);
    bad.escalation[0]!.after_s = 30;
    bad.escalation[2]!.after_s = 60;
    const msgs = notificationSchema.safeParse(bad).error?.issues.map((i) => i.message);
    expect(msgs).toContain('firstImmediate');
    expect(msgs).toContain('increasing');
  });
  it('only the last level may be empty (support desk)', () => {
    const bad = structuredClone(valid);
    bad.escalation[1]!.user_ids = [];
    expect(notificationSchema.safeParse(bad).error?.issues[0]?.message).toBe('recipients');
  });
  it('each recipient needs a channel; quiet hours need distinct times', () => {
    const bad = structuredClone(valid);
    bad.recipients[0]!.channels = [];
    bad.quiet_hours = { enabled: true, start: '22:00', end: '22:00', digest: true };
    const msgs = notificationSchema.safeParse(bad).error?.issues.map((i) => i.message);
    expect(msgs).toEqual(expect.arrayContaining(['channels', 'sameTime']));
  });
});

describe('integration validation', () => {
  it('webhooks must be public https endpoints (SSRF guard)', () => {
    expect(webhookSchema.safeParse({ url: 'https://erp.example.in/hook', events: ['alert.raised'] }).success).toBe(true);
    for (const url of ['http://erp.example.in/hook', 'https://127.0.0.1/x', 'https://10.1.2.3/x', 'https://192.168.1.5/x', 'https://172.20.0.1/x', 'https://169.254.169.254/latest', 'https://localhost/x'])
      expect(webhookSchema.safeParse({ url, events: ['alert.raised'] }).success, url).toBe(false);
    expect(webhookSchema.safeParse({ url: 'https://erp.example.in', events: [] }).success).toBe(false);
  });
  it('API keys need a name and scope', () => {
    expect(apiKeySchema.safeParse({ name: 'ERP', scopes: ['events:read'], expires_in_days: '90' }).success).toBe(true);
    expect(apiKeySchema.safeParse({ name: 'ERP', scopes: [], expires_in_days: '90' }).success).toBe(false);
    expect(apiKeySchema.safeParse({ name: 'ERP', scopes: ['admin:all'], expires_in_days: '90' }).success).toBe(false);
  });
  it('GSTIN format', () => {
    expect(ewaySchema.safeParse({ gstin: '33abcde1234f1z5', provider: 'gsp_partner', enabled: true }).success).toBe(true);
    expect(ewaySchema.safeParse({ gstin: '33ABCDE1234F1Y5', provider: 'gsp_partner', enabled: true }).success).toBe(false);
  });
  it('CSV upload type and size limits', () => {
    expect(checkCsvFile(null)).toBe('required');
    expect(checkCsvFile(new File(['a'], 'x.xlsx'))).toBe('csvType');
    expect(checkCsvFile(new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'x.csv'))).toBe('csvSize');
    expect(checkCsvFile(new File(['a,b,c'], 'bills.csv'))).toBeNull();
  });
});

describe('privacy, emergency and admin form validation', () => {
  it('P09: delete requests require typing DELETE', () => {
    const base = { kind: 'delete', subject: 'Visitor X', subject_contact: '9876543210', confirm: '' };
    expect(dataRequestSchema.safeParse(base).success).toBe(false);
    expect(dataRequestSchema.safeParse({ ...base, confirm: 'delete' }).success).toBe(true);
    expect(dataRequestSchema.safeParse({ ...base, kind: 'export' }).success).toBe(true);
  });
  it('retention cannot exceed the plan', () => {
    const s = retentionSchema(30);
    expect(s.safeParse({ clips_days: 31, snapshots_days: 30, events_days: 180, audit_days: 730 }).error?.issues[0]?.message).toBe('exceedsPlan');
    expect(s.safeParse({ clips_days: 30, snapshots_days: 30, events_days: 180, audit_days: 100 }).success).toBe(false);
  });
  it('emergency confirmations need a reason, a duration and (for panic) the phrase', () => {
    const s = buildConfirmSchema({ requireReason: true, confirmPhrase: 'PANIC', hasDuration: true });
    expect(s.safeParse({ reason: 'x', duration: 15, phrase: 'PANIC' }).success).toBe(false);
    expect(s.safeParse({ reason: 'Robbery in progress', duration: 15, phrase: 'panic' }).success).toBe(true);
    expect(s.safeParse({ reason: 'Robbery in progress', duration: 15, phrase: 'PANC' }).success).toBe(false);
  });
  it('maintenance windows need a scope target and end after start', () => {
    const base = { scope_type: 'tenant', scope_id: 'x', starts_at: '2026-12-02T10:00', ends_at: '2026-12-02T12:00', reason: 'DVR firmware', suppress_non_critical: true };
    expect(maintenanceSchema.safeParse(base).success).toBe(true);
    expect(maintenanceSchema.safeParse({ ...base, scope_id: '' }).success).toBe(false);
    expect(maintenanceSchema.safeParse({ ...base, scope_type: 'global', scope_id: '' }).success).toBe(true);
    expect(maintenanceSchema.safeParse({ ...base, ends_at: '2026-12-02T09:00' }).success).toBe(false);
  });
  it('AI fallback chain reordering', () => {
    expect(moveInChain(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveInChain(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });
  it('custom roles can never contain admin permissions', () => {
    expect(sanitizeCustomRolePermissions(['alerts:read', 'admin:tenants', 'alerts:read', 'bogus'])).toEqual(['alerts:read']);
  });
});

describe('tenant form validation', () => {
  it('staff + P10 consent capture', () => {
    expect(staffSchema.safeParse({ name: 'Meena', designation: 'Sales', phone: '', site_id: SITE }).success).toBe(true);
    expect(staffSchema.safeParse({ name: 'Meena', designation: 'Sales', phone: '123', site_id: SITE }).success).toBe(false);
    expect(consentSchema.safeParse({ method: 'paper', document_ref: 'F-12', confirmed: false }).success).toBe(false);
    expect(consentSchema.safeParse({ method: 'paper', document_ref: 'F-12', confirmed: true }).success).toBe(true);
  });
  it('invite requires an email or phone', () => {
    expect(inviteSchema.safeParse({ full_name: 'Ravi', email: '', phone: '', role_id: 'viewer' }).success).toBe(false);
    expect(inviteSchema.safeParse({ full_name: 'Ravi', email: '', phone: '9876543210', role_id: 'viewer' }).success).toBe(true);
  });
  it('event search: plate / waybill charset and time range', () => {
    const base = { q: '', plate: '', waybill: '', from: '', to: '', severity: 'all', site_id: '' };
    expect(eventSearchSchema.safeParse({ ...base, plate: 'TN37 CK4521' }).success).toBe(true);
    expect(eventSearchSchema.safeParse({ ...base, plate: "TN37'--" }).success).toBe(false);
    expect(eventSearchSchema.safeParse({ ...base, from: '2026-12-02T10:00', to: '2026-12-01T10:00' }).success).toBe(false);
  });
  it('dealer onboarding', () => {
    const v = { business_name: 'Thangam', vertical: 'jewellery', city: 'Salem', owner_name: 'Ravi', owner_phone: '9876543210', owner_email: '', cameras: '6', plan_id: 'pro', consent: true };
    expect(onboardSchema.safeParse(v).success).toBe(true);
    expect(onboardSchema.safeParse({ ...v, consent: false }).success).toBe(false);
    expect(onboardSchema.safeParse({ ...v, cameras: 0 }).success).toBe(false);
  });
  it('site + technician survey', () => {
    expect(siteSchema.safeParse({ name: 'Hub', address: '1 Main Rd', city: 'Hosur', connection: 'vpn' }).success).toBe(false);
    expect(surveyResultSchema.safeParse({ upload_mbps: '4.2', jitter_ms: '20', cameras_ok: '6', notes: '' }).success).toBe(true);
    expect(uploadSufficient(3.6, 6)).toBe(true);
    expect(uploadSufficient(3.5, 6)).toBe(false);
  });
});
