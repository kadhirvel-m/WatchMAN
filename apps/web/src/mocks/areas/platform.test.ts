/**
 * The platform mocks of the UI v2 contract additions behave realistically and every response conforms to
 * contracts/openapi.yaml (the contract watcher in src/test/setup.ts fails the test on any violation).
 */
import { describe, expect, it } from 'vitest';
import { get, post, del, patch } from '@/lib/api/client';
import { actAs, getTestDb } from '@/test/msw';

const OWNER = '00000000-0000-4000-8009-000000000004';
const VIEWER = '00000000-0000-4000-8009-000000000006';
const ADMIN = '00000000-0000-4000-8009-000000000001';
const DEALER = '00000000-0000-4000-8009-000000000009';

describe('platform mocks (UI v2 contract additions)', () => {
  it('live session → snapshot fallback for offline cameras, end session', async () => {
    actAs(OWNER);
    const db = getTestDb();
    const online = db.cameras.find((c) => c.status === 'online' && c.tenant_id === db.tenants[0]!.id)!;
    const s = await post('/cameras/{id}/live-sessions', { params: { id: online.id! }, body: { mode: 'auto', quality: 'sub' } });
    expect(s.mode).toBe('webrtc');
    expect(s.fallback.snapshot_url).toMatch(/^data:image\/svg/);
    await del('/cameras/{id}/live-sessions/{session_id}', { params: { id: online.id!, session_id: s.session_id } });
    const offline = db.cameras.find((c) => c.status === 'offline' && c.tenant_id === db.tenants[0]!.id);
    if (offline) {
      const o = await post('/cameras/{id}/live-sessions', { params: { id: offline.id! }, body: {} });
      expect(o.mode).toBe('snapshot');
      expect(o.fallback.reason).toBe('camera_offline');
    }
  });

  it('recordings, playback and rule test job lifecycle', async () => {
    actAs(OWNER);
    const cam = getTestDb().cameras[0]!;
    const to = new Date(Date.now() - 60_000);
    const from = new Date(to.getTime() - 6 * 3_600_000);
    const rec = await get('/cameras/{id}/recordings', { params: { id: cam.id! }, query: { from: from.toISOString(), to: to.toISOString() } });
    expect(rec.segments.length).toBeGreaterThan(0);
    const pb = await post('/cameras/{id}/playback', { params: { id: cam.id! }, body: { from: new Date(to.getTime() - 600_000).toISOString(), to: to.toISOString() } });
    expect(pb.coverage_ratio).toBeGreaterThan(0);
    await expect(post('/cameras/{id}/playback', { params: { id: cam.id! }, body: { from: from.toISOString(), to: new Date(from.getTime() + 3 * 3_600_000).toISOString() } })).rejects.toMatchObject({ status: 422 });
    const job = await post('/rules/test', { body: { rule_id: getTestDb().ruleDefinitions[0]!.id!, camera_id: cam.id!, from: new Date(to.getTime() - 300_000).toISOString(), to: to.toISOString() } });
    expect(job.status).toBe('queued');
    const res = await get('/rules/test/{job_id}', { params: { job_id: job.job_id } });
    expect(['queued', 'running', 'succeeded']).toContain(res.status);
  });

  it('analytics aggregates match the alert rows', async () => {
    actAs(OWNER);
    const ts = await get('/analytics/alerts/timeseries', { query: { bucket: 'day', group_by: 'severity' } });
    expect(ts.buckets.reduce((s, b) => s + b.total, 0)).toBe(ts.totals.total);
    const hm = await get('/analytics/alerts/heatmap');
    expect(hm.cells).toHaveLength(7 * 24);
    const ff = await get('/analytics/footfall');
    expect(ff.totals.entries).toBeGreaterThan(0);
    const rt = await get('/analytics/response-times');
    expect(rt.totals.alerts).toBeGreaterThanOrEqual(0);
    const up = await get('/analytics/cameras/uptime');
    expect(up.cameras.length).toBeGreaterThan(0);
  });

  it('self, organisation, admin and dealer additions', async () => {
    actAs(VIEWER);
    const sessions = await get('/me/sessions');
    const other = sessions.items.find((s) => !s.current)!;
    await del('/me/sessions/{id}', { params: { id: other.id } });
    expect((await get('/me/sessions')).items.some((s) => s.id === other.id)).toBe(false);
    const me = await patch('/me', { body: { display_name: 'Priya Venkat' } });
    expect(me.display_name).toBe('Priya Venkat');
    expect((await get('/status')).components.length).toBeGreaterThan(0);
    await expect(get('/analytics/footfall', { query: { from: '2026-01-01T00:00:00Z', to: '2026-12-01T00:00:00Z' } })).rejects.toMatchObject({ status: 422 });

    actAs(OWNER);
    const db = getTestDb();
    const sub = db.subscriptions.find((s) => s.tenant_id === db.tenants[0]!.id)!;
    const otherPlan = db.plans.find((p) => p.id !== sub.plan_id)!;
    const preview = await post('/subscriptions/{id}/plan-change', { params: { id: sub.id! }, body: { plan_id: otherPlan.id!, dry_run: true } });
    expect(preview.status).toBe('preview');
    const integ = db.integrations.find((i) => i.kind === 'webhook')!;
    expect((await post('/integrations/{id}/test', { params: { id: integ.id! } })).ok).toBe(true);

    actAs(ADMIN);
    expect((await get('/admin/dlq')).total).toBeGreaterThan(0);
    expect((await get('/admin/stream-fleet')).shards.length).toBe(3);
    expect((await get('/admin/whatsapp/templates')).templates.length).toBeGreaterThan(0);
    const models = await get('/admin/models');
    const canary = models.items.find((m) => m.stage === 'canary')!;
    const rolled = await post('/admin/models/{id}/rollout', { params: { id: canary.id }, body: { stage: 'rollback', reason: 'False alarms up at Lakshmi' } });
    expect(rolled.stage).toBe('retired');

    actAs(DEALER);
    expect((await get('/inventory')).items.length).toBeGreaterThan(0);
  });
});
