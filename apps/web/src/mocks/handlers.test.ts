import { describe, expect, it } from 'vitest';
import { api, ApiError } from '@/lib/api/client';
import { actAs, getTestDb } from '@/test/msw';

const KAVERI_OWNER = '00000000-0000-4000-8009-000000000008';
const VIEWER = '00000000-0000-4000-8009-000000000006';
const SUPPORT = '00000000-0000-4000-8009-000000000002';
const LAKSHMI = '00000000-0000-4000-8001-000000000001';
const LAKSHMI_ALERT = '00000000-0000-4000-8008-000000000001';
const COUNTER_CAM = '00000000-0000-4000-8005-000000000002';

const status = (p: Promise<unknown>) => p.then(() => 200, (e: unknown) => (e instanceof ApiError ? e.status : -1));

describe('mock gateway contract behaviour', () => {
  it('P05: a tenant can never read another tenant’s alerts, cameras or sites', async () => {
    actAs(KAVERI_OWNER);
    expect(await status(api.alert(LAKSHMI_ALERT))).toBe(404);
    expect(await status(api.camera(COUNTER_CAM))).toBe(404);
    const sites = await api.sites();
    expect(sites.every((s) => s.tenant_id !== LAKSHMI)).toBe(true);
    const alerts = await api.alerts({});
    expect(alerts.items.every((a) => a.tenant_id !== LAKSHMI)).toBe(true);
  });

  it('enforces RBAC: a viewer cannot acknowledge alerts or change zones', async () => {
    actAs(VIEWER);
    expect(await status(api.alerts({}))).toBe(200);
    expect(await status(api.ackAlert(LAKSHMI_ALERT, { action: 'ack' }))).toBe(403);
    expect(await status(api.saveZones(COUNTER_CAM, { base_version: 3, zones: [] }))).toBe(403);
  });

  it('view-as impersonation is read-only and audited', async () => {
    actAs(SUPPORT, LAKSHMI);
    expect(await status(api.alerts({}))).toBe(200);
    expect(await status(api.ackAlert(LAKSHMI_ALERT, { action: 'ack' }))).toBe(403);
  });

  it('acknowledging updates status, records the ack and writes an audit entry', async () => {
    const a = await api.ackAlert(LAKSHMI_ALERT, { action: 'false_alarm', note: 'cat' });
    expect(a.status).toBe('false_alarm');
    expect(a.acks.at(-1)?.note).toBe('cat');
    expect(getTestDb().audit[0]?.action).toBe('alert.false_alarm');
  });

  it('P13: zone saves are versioned, conflict-checked and can be rolled back', async () => {
    const current = await api.zones(COUNTER_CAM);
    expect(await status(api.saveZones(COUNTER_CAM, { base_version: current.version - 1, zones: current.zones }))).toBe(409);
    const saved = await api.saveZones(COUNTER_CAM, { base_version: current.version, zones: current.zones.slice(0, 1) });
    expect(saved.version).toBe(current.version + 1);
    const rolled = await api.rollbackZones(COUNTER_CAM, current.version);
    expect(rolled.zones).toHaveLength(current.zones.length);
    expect(rolled.version).toBe(saved.version + 1);
    const versions = await api.zoneVersions(COUNTER_CAM);
    expect(versions[0]?.version).toBe(rolled.version);
  });

  it('rejects invalid zone polygons server-side', async () => {
    const current = await api.zones(COUNTER_CAM);
    const bad = [{ ...current.zones[0]!, polygon: [[0, 0], [2, 2], [0, 1]] as [number, number][] }];
    expect(await status(api.saveZones(COUNTER_CAM, { base_version: current.version, zones: bad }))).toBe(422);
  });

  it('P10: withdrawing face consent schedules template deletion within 24h', async () => {
    const before = Date.now();
    const s = await api.withdrawConsent('00000000-0000-4000-8012-000000000001', { reason: 'Left the company' });
    expect(s.consent.status).toBe('withdrawn');
    const due = new Date(s.face_delete_due_at!).getTime();
    expect(due - before).toBeLessThanOrEqual(24 * 3600_000 + 1000);
  });

  it('emergency actions require a reason and bounded duration, and global scope needs admin', async () => {
    expect(await status(api.triggerEmergency({ action: 'mute', scope_type: 'tenant', scope_id: null, reason: '', duration_min: 30 }))).toBe(422);
    expect(await status(api.triggerEmergency({ action: 'mute', scope_type: 'tenant', scope_id: null, reason: 'Renovation work', duration_min: 99999 }))).toBe(422);
    expect(await status(api.triggerEmergency({ action: 'mute', scope_type: 'global', scope_id: null, reason: 'Renovation work', duration_min: 30 }))).toBe(403);
    const e = await api.triggerEmergency({ action: 'mute', scope_type: 'tenant', scope_id: null, reason: 'Renovation work', duration_min: 30 });
    expect(new Date(e.expires_at).getTime()).toBeGreaterThan(Date.now());
    expect((await api.emergencyStates()).map((x) => x.id)).toContain(e.id);
  });

  it('A01: verification fallback marks alerts unverified rather than dropping them', async () => {
    const page = await api.alerts({ limit: 50 });
    expect(page.items.some((a) => a.verification.status === 'unverified' && a.severity !== 'low')).toBe(true);
  });

  it('paginates with cursors', async () => {
    const p1 = await api.alerts({ limit: 10 });
    expect(p1.items).toHaveLength(10);
    const p2 = await api.alerts({ limit: 10, cursor: p1.next_cursor! });
    expect(p2.items[0]?.id).not.toBe(p1.items[0]?.id);
  });
});
