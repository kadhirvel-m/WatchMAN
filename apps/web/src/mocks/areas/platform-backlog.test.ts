/**
 * The competitor-backlog (BL-xx) mocks behave realistically and every response conforms to
 * contracts/openapi.yaml (the contract watcher in src/test/setup.ts fails the test on any violation).
 */
import { describe, expect, it } from 'vitest';
import { del, get, patch, post, put } from '@/lib/api/client';
import { actAs, getTestDb } from '@/test/msw';

const OWNER = '00000000-0000-4000-8009-000000000004';
const VIEWER = '00000000-0000-4000-8009-000000000006';
const KAVERI_OWNER = '00000000-0000-4000-8009-000000000008';
const ADMIN = '00000000-0000-4000-8009-000000000001';
const TECH = '00000000-0000-4000-8009-000000000010';

const lakshmi = () => getTestDb().tenants[0]!.id!;
const siteOf = (tenant: string) => getTestDb().sites.find((s) => s.tenant_id === tenant)!;

describe('platform backlog mocks (BL-xx contract additions)', () => {
  it('escrow config round-trips and drives the status (BL-01)', async () => {
    actAs(OWNER);
    const site = siteOf(lakshmi());
    const cfg = await get('/sites/{id}/escrow-config', { params: { id: site.id! } });
    const saved = await put('/sites/{id}/escrow-config', { params: { id: site.id! }, body: { enabled: true, buffer_hours: 24, keyframe_interval_s: 20, camera_ids: cfg.camera_ids.slice(0, 1) } });
    expect(saved.buffer_hours).toBe(24);
    expect(saved.estimated_month_cost_paise).toBeLessThan(cfg.estimated_month_cost_paise + 1);
    const status = await get('/escrow');
    expect(status.items.find((s) => s.site_id === site.id)?.cameras_escrowed).toBe(1);
    const objects = await get('/escrow/objects');
    expect(objects.items.every((o) => o.sha256.length === 64)).toBe(true);
  });

  it('suppressions refuse safety classes; snoozes can be cancelled (BL-05, BL-04)', async () => {
    actAs(OWNER);
    const cam = getTestDb().cameras.find((c) => c.tenant_id === lakshmi())!;
    const region = [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4]];
    await expect(post('/suppressions', { body: { camera_id: cam.id!, rule_id: 'safety.fire', class: 'fire', region } })).rejects.toMatchObject({ status: 409 });
    const s = await post('/suppressions', { body: { camera_id: cam.id!, rule_id: 'security.intrusion', class: 'cat', region } });
    expect(s.status).toBe('active');
    await del('/suppressions/{id}', { params: { id: s.id } });
    expect((await get('/suppressions', { query: { status: 'revoked' } })).items.some((x) => x.id === s.id)).toBe(true);
    const snoozes = await get('/snoozes');
    await del('/snoozes/{id}', { params: { id: snoozes.items[0]!.id } });
    expect((await get('/snoozes')).items).toHaveLength(snoozes.items.length - 1);
    actAs(VIEWER);
    await expect(post('/suppressions', { body: { camera_id: cam.id!, rule_id: 'security.intrusion', class: 'cat', region } })).rejects.toMatchObject({ status: 403 });
  });

  it('one acknowledgement closes a whole thread (BL-06)', async () => {
    actAs(OWNER);
    const threads = await get('/alert-threads', { query: { status: 'open' } });
    const t = threads.items[0];
    if (!t) return;
    const acked = await post('/alert-threads/{id}/ack', { params: { id: t.id } });
    expect(acked.status).not.toBe('open');
    const db = getTestDb();
    expect(db.alerts.filter((a) => t.alert_ids.includes(a.id ?? '')).every((a) => a.status !== 'open')).toBe(true);
  });

  it('checklists, privacy masks, signage, register and prompt rules (BL-07, BL-09, BL-11)', async () => {
    actAs(OWNER);
    const site = siteOf(lakshmi());
    expect((await get('/checklist-runs', { query: { kind: 'closing' } })).items.every((r) => r.kind === 'closing')).toBe(true);
    const cl = await get('/sites/{id}/checklists', { params: { id: site.id! } });
    const saved = await put('/sites/{id}/checklists', { params: { id: site.id! }, body: { auto_arm: true, closing_items: cl.closing_items.map((i) => ({ key: i.key, label: { en: i.label.en }, enabled: true })) } });
    expect(saved.auto_arm).toBe(true);
    const cam = getTestDb().cameras.find((c) => c.tenant_id === lakshmi())!;
    const masks = await put('/cameras/{id}/privacy-masks', { params: { id: cam.id! }, body: { face_blur_exports: true, masks: [{ id: 'w1', polygon: [[0, 0], [0.2, 0], [0.2, 0.2]] }] } });
    expect(masks.version).toBeGreaterThan(1);
    const sign = await post('/privacy/signage', { body: { site_id: site.id!, size: 'A4', languages: ['ta', 'en'] } });
    expect(sign.qr_url).toContain(sign.intake_code);
    expect((await get('/privacy/register')).items.length).toBeGreaterThan(0);
    const rule = await post('/rules/compile', { body: { prompt: 'Alert if a lorry waits at the gate for 20 min at night' } });
    expect(rule.rule.trigger.classes).toContain('truck');
    expect(rule.shadow_hours).toBe(48);
  });

  it('evidence certificate needs a sealed pack (BL-08) and certificates list (BL-32)', async () => {
    actAs(OWNER);
    const db = getTestDb();
    const sealed = db.evidencePacks.find((p) => p.sealed_at && p.tenant_id === lakshmi());
    if (sealed) {
      const cert = await post('/evidence-packs/{id}/certificate', { params: { id: sealed.id! }, body: { variant: 'court_bsa63', signer_name: 'Lakshmi Narayanan' } });
      expect(cert.verify_url).toContain(cert.sha256);
    }
    const certs = await get('/certificates');
    expect(certs.items.length).toBeGreaterThanOrEqual(3);
    const gen = await post('/certificates', { body: { kind: 'roi', period: '2026-11' } });
    expect(gen.status).toBe('generating');
  });

  it('deterrence, appearance search, billing exceptions, quality and bandwidth (BL-13, 15, 16, 20, 21)', async () => {
    actAs(OWNER);
    const outs = await get('/deterrence/outputs');
    const msgs = await get('/deterrence/messages', { query: { language: 'ta' } });
    const trig = await post('/deterrence/outputs/{id}/trigger', { params: { id: outs.items[0]!.id }, body: { message_id: msgs.items[0]!.id } });
    expect(trig.status).toBe('sent');
    const found = await post('/search/appearance', { body: { kind: 'person', attributes: { upper_color: 'red' } } });
    expect(found.results.every((r) => r.score <= 1)).toBe(true);
    const ex = await get('/billing-exceptions', { query: { status: 'new' } });
    const reviewed = await patch('/billing-exceptions/{id}', { params: { id: ex.items[0]!.id }, body: { status: 'flagged', note: 'Discount without approval' } });
    expect(reviewed.status).toBe('flagged');
    const rules = await get('/billing-exception-rules');
    await put('/billing-exception-rules', { body: { rules: rules.rules.map((r) => ({ key: r.key, kind: r.kind, enabled: r.enabled, ...(r.threshold === null || r.threshold === undefined ? {} : { threshold: r.threshold }) })), digest_whatsapp: false } });
    expect((await get('/billing-exception-rules')).digest_whatsapp).toBe(false);
    expect((await get('/analytics/cameras/quality')).cameras.length).toBeGreaterThan(0);
    const site = siteOf(lakshmi());
    const bw = await put('/sites/{id}/bandwidth-mode', { params: { id: site.id! }, body: { mode: 'saver', month_cap_gb: 200 } });
    expect(bw.mode).toBe('saver');
  });

  it('patrol, live shares, robbery mode and drills (BL-22, 35, 10)', async () => {
    actAs(OWNER);
    const site = siteOf(lakshmi());
    expect((await get('/patrol/rounds')).items.length).toBeGreaterThan(0);
    const cfg = await get('/sites/{id}/patrol-config', { params: { id: site.id! } });
    expect((await put('/sites/{id}/patrol-config', { params: { id: site.id! }, body: { enabled: true, round_interval_min: 45, checkpoints: cfg.checkpoints } })).round_interval_min).toBe(45);
    const cam = getTestDb().cameras.find((c) => c.tenant_id === lakshmi())!;
    await expect(post('/live-shares', { body: { camera_ids: [cam.id!], expires_minutes: 500 } })).rejects.toMatchObject({ status: 422 });
    const share = await post('/live-shares', { body: { camera_ids: [cam.id!], expires_minutes: 30, label: 'Police inspector' } });
    expect(share.url).toMatch(/\/share\//);
    await del('/live-shares/{id}', { params: { id: share.id } });
    expect((await get('/live-shares', { query: { status: 'revoked' } })).items.some((s) => s.id === share.id && s.url === null)).toBe(true);
    const ec = await get('/emergency/config');
    expect(ec.silent_mode).toBe(true);
    expect((await put('/emergency/config', { body: { silent_mode: false } })).silent_mode).toBe(false);
    const drill = await post('/emergency/drills', { body: { site_id: site.id! } });
    expect(drill.status).toBe('running');
    expect((await get('/synopsis-reels')).items.length).toBeGreaterThan(0);
  });

  it('logistics proof, packing, weighbridge and gate photos (BL-23, 24, 25, 31)', async () => {
    actAs(KAVERI_OWNER);
    const ships = await get('/shipments', { query: { proof_status: 'ready' } });
    const ready = ships.items[0];
    if (ready) {
      const link = await post('/shipments/{id}/share', { params: { id: ready.id }, body: { contact_name: 'Saravana dispatch', phone: '+919876500000' } });
      expect(link.channel).toBe('whatsapp');
      expect((await get('/shipments/{id}', { params: { id: ready.id } })).shares.some((s) => s.link_id === link.link_id)).toBe(true);
    }
    const stations = await get('/packing-stations');
    expect(stations.stations.length).toBeGreaterThan(0);
    const clips = await get('/packing-clips', { query: { order_id: 'OD4021' } });
    expect(clips.items.length).toBeGreaterThan(0);
    expect((await get('/weighbridge-tickets', { query: { match: 'plate_mismatch' } })).items.every((t) => t.match === 'plate_mismatch')).toBe(true);
    const v = getTestDb().vehicles.find((x) => x.tenant_id === getTestDb().tenants[1]!.id)!;
    expect((await get('/vehicles-seen/{id}/photos', { params: { id: v.id! } })).frames.length).toBeGreaterThan(0);
    expect((await get('/analytics/queues')).zones.length).toBeGreaterThanOrEqual(0);
    expect((await get('/analytics/occupancy')).buckets.length).toBeGreaterThanOrEqual(0);
  });

  it('branch league, service times, watch-list gate, crime network, operator console, SSO, placement (BL-33, 17, 38, 43, 42, 46, 36)', async () => {
    actAs(OWNER);
    const league = await get('/analytics/branches');
    expect(league.sites.map((s) => s.rank)).toEqual(league.sites.map((_, i) => i + 1));
    await get('/analytics/service-times');
    const inc = getTestDb().incidents.find((i) => i.tenant_id === lakshmi());
    if (inc) await expect(post('/watchlist', { body: { label: 'Repeat shoplifter', incident_id: inc.id!, reason: 'Two thefts in November' } })).rejects.toMatchObject({ status: 409 });
    const ca = await post('/crime-alerts', { body: { title: 'Recce on a black Pulsar', body: 'Two men circling the street twice after 18:30.' } });
    expect(ca.status).toBe('pending');
    await expect(put('/sso/config', { body: { enabled: true, protocol: 'oidc' } })).rejects.toMatchObject({ status: 422 });
    expect((await put('/sso/config', { body: { enabled: true, protocol: 'oidc', issuer: 'https://login.example.in', client_id: 'wm', domains: ['example.in'] } })).enabled).toBe(true);
    expect((await get('/sites/{id}/placement-scores', { params: { id: siteOf(lakshmi()).id! } })).items.length).toBeGreaterThan(0);
    actAs(ADMIN);
    const queue = await get('/admin/crime-alerts', { query: { status: 'pending' } });
    const mod = await patch('/admin/crime-alerts/{id}', { params: { id: queue.items[0]!.id }, body: { status: 'published' } });
    expect(mod.status).toBe('published');
    const ops = await get('/admin/operator/queue');
    if (ops.items[0]) expect((await post('/admin/operator/queue/{id}/disposition', { params: { id: ops.items[0].id }, body: { code: 'false_alarm' } })).status).toBe('done');
    actAs(TECH);
    const cam = getTestDb().cameras[0]!;
    expect((await post('/placement-scores', { body: { camera_id: cam.id!, pack: 'jewellery.counter' } })).pack).toBe('jewellery.counter');
    await expect(get('/access-events')).rejects.toMatchObject({ status: 403 });
    actAs(OWNER);
    expect((await get('/access-events', { query: { kind: 'door_forced' } })).items.every((e) => e.kind === 'door_forced')).toBe(true);
    expect((await get('/edge-boxes')).items.length).toBeGreaterThanOrEqual(0);
  });
});
