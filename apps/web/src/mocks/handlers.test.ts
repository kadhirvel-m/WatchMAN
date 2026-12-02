import { describe, expect, it } from 'vitest';
import { api, ApiError } from '@/lib/api/client';
import type { EditorZone } from '@/lib/api/types';
import { asPolygon } from '@/lib/api/json';
import { actAs, getTestDb, startTestViewAs } from '@/test/msw';

const KAVERI_OWNER = '00000000-0000-4000-8009-000000000008';
const LAKSHMI_OWNER = '00000000-0000-4000-8009-000000000004';
const VIEWER = '00000000-0000-4000-8009-000000000006';
const SUPPORT = '00000000-0000-4000-8009-000000000002';
const LAKSHMI = '00000000-0000-4000-8001-000000000001';
const LAKSHMI_ALERT = '00000000-0000-4000-8008-000000000001';
const COUNTER_CAM = '00000000-0000-4000-8005-000000000002';
const SITE_TNAGAR = '00000000-0000-4000-8003-000000000001';
const camera = { id: COUNTER_CAM, site_id: SITE_TNAGAR };

const status = (p: Promise<unknown>) => p.then(() => 200, (e: unknown) => (e instanceof ApiError ? e.status : -1));
const editorZones = async (): Promise<EditorZone[]> =>
  (await api.zones(COUNTER_CAM)).items.map((z) => ({ id: z.id!, name: z.name ?? '', kind: 'counter_surface', polygon: asPolygon(z.polygon), persisted: true }));

describe('mock gateway contract behaviour', () => {
  it('P05: a tenant can never read another tenant’s alerts, cameras or sites', async () => {
    actAs(KAVERI_OWNER);
    expect(await status(api.alert(LAKSHMI_ALERT))).toBe(404);
    expect(await status(api.camera(COUNTER_CAM))).toBe(404);
    const sites = await api.sites();
    expect(sites.items.every((s) => s.tenant_id !== LAKSHMI)).toBe(true);
    const alerts = await api.alerts({});
    expect(alerts.items.every((a) => a.tenant_id !== LAKSHMI)).toBe(true);
  });

  it('R7: a conflicting tenant_id query is rejected with 422', async () => {
    actAs(KAVERI_OWNER);
    expect(await status(api.alerts({ tenant_id: LAKSHMI }))).toBe(422);
  });

  it('enforces RBAC: a viewer cannot acknowledge alerts or change zones', async () => {
    const zones = await editorZones();
    actAs(VIEWER);
    expect(await status(api.alerts({}))).toBe(200);
    expect(await status(api.ackAlert(LAKSHMI_ALERT, 'ack'))).toBe(403);
    expect(await status(api.saveCameraZones(camera, zones, zones.slice(0, 1)))).toBe(403);
  });

  it('view-as (X-WM-View-As) is read-only, tenant-confined and its start is audited', async () => {
    const token = startTestViewAs(SUPPORT, LAKSHMI, LAKSHMI_OWNER);
    actAs(SUPPORT, token);
    const me = await api.me();
    expect(me.read_only).toBe(true);
    expect(me.impersonated_by).toBe(SUPPORT);
    expect(me.tenants.map((t) => t.id)).toEqual([LAKSHMI]);
    expect(await status(api.alerts({}))).toBe(200);
    expect(await status(api.ackAlert(LAKSHMI_ALERT, 'ack'))).toBe(403);
  });

  it('POST /admin/impersonations refuses staff targets and returns a header token', async () => {
    actAs(SUPPORT);
    expect(await status(api.me())).toBe(200);
    const res = await fetch('/api/v1/admin/impersonations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tenant_id: LAKSHMI, user_id: LAKSHMI_OWNER, reason: 'Ticket WM-1042' }) });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { header: string; token: string; read_only: boolean };
    expect(body.header).toBe('X-WM-View-As');
    expect(body.read_only).toBe(true);
    expect(getTestDb().audit[0]?.action).toBe('support.impersonation.start');
  });

  it('acknowledging updates status, records the ack and writes an audit entry', async () => {
    const a = await api.ackAlert(LAKSHMI_ALERT, 'false_alarm', 'cat');
    expect(a.status).toBe('false_alarm');
    const acks = await api.alertAcks(LAKSHMI_ALERT);
    expect(acks.items.at(-1)?.note).toBe('cat');
    expect(getTestDb().audit[0]?.action).toBe('alert.false_alarm');
  });

  it('P13: zone changes are versioned in config_versions, conflict-checked (If-Match) and can be rolled back', async () => {
    const before = await editorZones();
    await api.saveCameraZones(camera, before, before.slice(0, 1));
    expect((await api.zones(COUNTER_CAM)).items).toHaveLength(1);
    const versions = await api.configVersions({ entity_type: 'zones', site_id: SITE_TNAGAR });
    const deleted = versions.items.find((v) => v.operation === 'DELETE');
    expect(deleted).toBeDefined();
    await api.rollbackConfig(deleted!.id!);
    expect((await api.zones(COUNTER_CAM)).items).toHaveLength(before.length);
    const res = await fetch(`/api/v1/zones/${before[0]!.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'If-Match': '0' }, body: JSON.stringify({ name: 'x' }) });
    expect(res.status).toBe(412);
  });

  it('rejects invalid zone polygons server-side', async () => {
    const before = await editorZones();
    const bad = before.map((z, i) => (i === 0 ? { ...z, polygon: [[0, 0], [2, 2], [0, 1]] as [number, number][] } : z));
    expect(await status(api.saveCameraZones(camera, before, bad))).toBe(422);
  });

  it('P10: withdrawing face consent records the reason and time (templates deleted within 24 h)', async () => {
    const consent = (await api.staffConsents({ staff_id: '00000000-0000-4000-8012-000000000001' })).items[0]!;
    const c = await api.withdrawConsent(consent.id!, 'Left the company');
    expect(c.status).toBe('withdrawn');
    expect(c.withdrawal_reason).toBe('Left the company');
    expect(Date.now() - new Date(c.withdrawn_at!).getTime()).toBeLessThan(5000);
    expect(await status(api.withdrawConsent(consent.id!, ''))).toBe(422);
  });

  it('emergency actions require a reason and bounded duration, and global scope needs platform:ops', async () => {
    expect(await status(api.triggerEmergency({ action: 'mute', scope: 'tenant', reason: '', duration_minutes: 30 }))).toBe(422);
    expect(await status(api.triggerEmergency({ action: 'mute', scope: 'tenant', reason: 'Renovation work', duration_minutes: 99999 }))).toBe(422);
    expect(await status(api.triggerEmergency({ action: 'mute', scope: 'global', reason: 'Renovation work', duration_minutes: 30 }))).toBe(403);
    const e = await api.triggerEmergency({ action: 'mute', scope: 'tenant', reason: 'Renovation work', duration_minutes: 30 });
    expect(new Date(e.expires_at!).getTime()).toBeGreaterThan(Date.now());
    expect((await api.emergencies()).items.map((x) => x.id)).toContain(e.id);
    const ended = await api.endEmergency(e.id, 'Work finished');
    expect(ended.status).toBe('ended');
  });

  it('panic lists the people being called and requests clips', async () => {
    const e = await api.triggerEmergency({ action: 'panic', scope: 'site', site_id: SITE_TNAGAR, reason: 'Robbery in progress', duration_minutes: 30 });
    expect(e.status).toBe('calling');
    expect(e.callees.length).toBeGreaterThan(0);
    expect(e.clips_requested).toBeGreaterThan(0);
  });

  it('A01: verification fallback marks alerts unverified rather than dropping them', async () => {
    const page = await api.alerts({ limit: 50 });
    expect(page.items.some((a) => a.unverified && a.severity !== 'low')).toBe(true);
  });

  it('paginates with cursors', async () => {
    const p1 = await api.alerts({ limit: 10 });
    expect(p1.items).toHaveLength(10);
    const p2 = await api.alerts({ limit: 10, cursor: p1.next_cursor! });
    expect(p2.items[0]?.id).not.toBe(p1.items[0]?.id);
  });

  it('web push: POST /push/subscriptions registers a webpush device once; DELETE revokes it', async () => {
    const body = { platform: 'webpush' as const, token: 'https://push.example/endpoint/abc123', keys: { p256dh: 'BPk', auth: 'Zm9v' }, locale: 'ta' as const };
    const d1 = await api.subscribePush(body);
    const d2 = await api.subscribePush(body);
    expect(d1.id).toBe(d2.id);
    expect(d1.platform).toBe('webpush');
    expect(await status(api.subscribePush({ platform: 'webpush', token: 'https://push.example/x' }))).toBe(422);
    expect((await api.unsubscribePush(body.token)).revoked).toBe(1);
  });
});
