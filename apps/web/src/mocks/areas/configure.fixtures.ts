/**
 * Mock fixtures owned by the `configure` area. Runs once at the end of createMockDb() (and on every test DB reset).
 * Appends to core tables only where the row is configuration the configure screens own (escalation chains,
 * notification policies, connectors, API keys, one recorder) and keeps resources the core DB has no table for
 * (schedules, site connectors) in `areaStore(db, 'configure', …)`. Deterministic: ids from ctx.id(83xx, n),
 * timestamps from ctx.now.
 */
import type * as T from '@/lib/api/types';
import { toJson } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { areaStore, type AreaSeed, type SeedCtx } from './store';

export type SiteConnector = T.Schemas['SiteConnectors'];

/** id groups of this area (SCREENS.md §3: 8300–8399). */
export const CFG = { schedule: 8301, connector: 8302, escalation: 8303, notifyPolicy: 8304, integration: 8305, run: 8306, apiKey: 8307, recorder: 8308, maintenance: 8309 } as const;

export interface ConfigureStore {
  schedules: T.Schedule[];
  siteConnectors: SiteConnector[];
}

export const configureStore = (db: MockDb) => areaStore<ConfigureStore>(db, 'configure', () => ({ schedules: [], siteConnectors: [] }));

const ago = (now: number, min: number) => new Date(now - min * 60_000).toISOString();
const ahead = (now: number, min: number) => new Date(now + min * 60_000).toISOString();
/** IST calendar date `days` from now (YYYY-MM-DD). */
const istDate = (now: number, days: number) => new Date(now + days * 86_400_000 + 330 * 60_000).toISOString().slice(0, 10);

function schedules(ctx: SeedCtx): T.Schedule[] {
  const { now, id, tenants, sites } = ctx;
  const created = ago(now, 60 * 24 * 40);
  const mk = (n: number, tenant: string, site: string | null, name: string, kind: string, windows: { days: number[]; start: string; end: string }[], exceptions: { date: string; closed?: boolean; start?: string; end?: string }[] = [], version = 1): T.Schedule => ({
    id: id(CFG.schedule, n), tenant_id: tenant, site_id: site, name, kind, timezone: 'Asia/Kolkata', windows: toJson(windows), exceptions: toJson(exceptions), version,
    created_at: created, updated_at: ago(now, 60 * 24 * (10 - n)), deleted_at: null,
  });
  const festivals = [
    { date: istDate(now, 9), closed: true },
    { date: istDate(now, 24), start: '09:00', end: '23:00' },
    { date: istDate(now, 41), closed: true },
  ];
  return [
    mk(1, tenants.lakshmi, sites.tnagar, 'T. Nagar business hours', 'business_hours', [{ days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '21:00' }, { days: [7], start: '11:00', end: '20:00' }], festivals, 3),
    mk(2, tenants.lakshmi, sites.tnagar, 'T. Nagar night arming', 'after_hours', [{ days: [1, 2, 3, 4, 5, 6, 7], start: '21:30', end: '09:30' }], [], 2),
    mk(3, tenants.lakshmi, sites.mylapore, 'Mylapore business hours', 'business_hours', [{ days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '20:30' }], [{ date: istDate(now, 9), closed: true }]),
    mk(4, tenants.lakshmi, sites.mylapore, 'Mylapore lunch closure', 'custom', [{ days: [1, 2, 3, 4, 5, 6], start: '13:30', end: '15:00' }]),
    mk(5, tenants.lakshmi, null, 'Safe-room access window', 'custom', [{ days: [1, 2, 3, 4, 5, 6], start: '09:30', end: '10:30' }, { days: [1, 2, 3, 4, 5, 6], start: '20:30', end: '21:30' }]),
    mk(6, tenants.kaveri, sites.peelamedu, 'Peelamedu shifts A + B', 'business_hours', [{ days: [1, 2, 3, 4, 5, 6], start: '06:00', end: '22:00' }], [{ date: istDate(now, 5), start: '06:00', end: '14:00' }], 2),
    mk(7, tenants.kaveri, sites.peelamedu, 'Peelamedu night watch', 'after_hours', [{ days: [1, 2, 3, 4, 5, 6, 7], start: '22:00', end: '06:00' }]),
    mk(8, tenants.kaveri, null, 'Always on', 'always', [{ days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '23:59' }]),
  ];
}

function connectors(ctx: SeedCtx): SiteConnector[] {
  const { now, id, tenants, sites } = ctx;
  return [
    { id: id(CFG.connector, 1), tenant_id: tenants.lakshmi, site_id: sites.tnagar, kind: 'wireguard_router', serial: 'WM-GL-AR300-0412', status: 'online', tunnel_ip: '10.8.0.2', public_key: 'k7Hq…Xw=', allowed_ips: ['10.8.0.0/24'], last_handshake_at: ago(now, 1), installed_at: ago(now, 60 * 24 * 60), installed_by: id(9, 10), revoked_at: null, created_at: ago(now, 60 * 24 * 60), updated_at: ago(now, 1) },
    { id: id(CFG.connector, 2), tenant_id: tenants.kaveri, site_id: sites.peelamedu, kind: 'wireguard_router', serial: 'WM-GL-MT3000-0077', status: 'online', tunnel_ip: '10.8.0.3', public_key: 'b2Lm…Qa=', allowed_ips: ['10.8.0.0/24'], last_handshake_at: ago(now, 2), installed_at: ago(now, 60 * 24 * 45), installed_by: id(9, 10), revoked_at: null, created_at: ago(now, 60 * 24 * 45), updated_at: ago(now, 2) },
    { id: id(CFG.connector, 3), tenant_id: tenants.freight, site_id: sites.hosur, kind: 'wireguard_router', serial: 'WM-GL-MT3000-0103', status: 'offline', tunnel_ip: '10.8.0.4', public_key: 'p9Zr…Kc=', allowed_ips: ['10.8.0.0/24'], last_handshake_at: ago(now, 60 * 7), installed_at: ago(now, 60 * 24 * 6), installed_by: id(9, 10), revoked_at: null, created_at: ago(now, 60 * 24 * 6), updated_at: ago(now, 60 * 7) },
  ];
}

/** ctx.id pads the group to 3 digits after a leading 8, which yields a 5-digit segment for 83xx groups; keep those valid UUIDs. */
export const cfgId = (group: number, n: number, core: SeedCtx['id']) => (group >= 1000 ? `00000000-0000-4000-${group}-${String(n).padStart(12, '0')}` : core(group, n));

export const seed: AreaSeed = (db, rawCtx) => {
  const ctx: SeedCtx = { ...rawCtx, id: (g, n) => cfgId(g, n, rawCtx.id) };
  const { now, id, tenants, sites } = ctx;
  const created = ago(now, 60 * 24 * 40);
  const store = configureStore(db);
  store.schedules = schedules(ctx);
  store.siteConnectors = connectors(ctx);

  // A second recorder at Mylapore whose login keeps failing (V02: WatchMAN stops retrying after 3).
  db.recorders.push({
    id: id(CFG.recorder, 1), tenant_id: tenants.lakshmi, site_id: sites.mylapore, name: 'NVR first floor', vendor: 'hikvision', host: '10.8.0.13', rtsp_port: 554, http_port: 80, channels: 4,
    model: 'DS-7604NI-K1', firmware: 'V4.30.085', status: 'auth_failed', has_credentials: true, auth_failures: 3, clock_offset_ms: 184_000, max_sessions: 4,
    last_seen_at: ago(now, 60 * 5), config_version: 2, created_at: created, updated_at: ago(now, 60 * 5),
  });

  db.escalationPolicies.push(
    { id: id(CFG.escalation, 1), tenant_id: tenants.lakshmi, site_id: sites.tnagar, name: 'Night watch — safe room', is_default: false, min_severity: 'high', repeat_last_level: true, version: 4,
      levels: toJson([{ level: 1, after_s: 0, channels: ['whatsapp', 'voice'], targets: [{ user_id: id(9, 5) }] }, { level: 2, after_s: 90, channels: ['voice'], targets: [{ user_id: id(9, 4) }] }, { level: 3, after_s: 240, channels: ['voice'], targets: [{ watchman_support: true }] }]),
      created_at: created, updated_at: ago(now, 60 * 24 * 4) },
    { id: id(CFG.escalation, 2), tenant_id: tenants.lakshmi, site_id: sites.mylapore, name: 'Mylapore daytime', is_default: false, min_severity: 'medium', repeat_last_level: false, version: 1,
      levels: toJson([{ level: 1, after_s: 0, channels: ['whatsapp'], targets: [{ user_id: id(9, 5) }, { user_id: id(9, 6) }] }, { level: 2, after_s: 300, channels: ['whatsapp', 'sms'], targets: [{ user_id: id(9, 4) }] }]),
      created_at: created, updated_at: created },
    { id: id(CFG.escalation, 3), tenant_id: tenants.kaveri, site_id: null, name: 'Default', is_default: true, min_severity: 'medium', repeat_last_level: false, version: 2,
      levels: toJson([{ level: 1, after_s: 0, channels: ['whatsapp'], targets: [{ user_id: id(9, 8) }] }, { level: 2, after_s: 180, channels: ['voice'], targets: [{ watchman_support: true }] }]),
      created_at: created, updated_at: created },
  );

  db.notificationPolicies.push(
    { id: id(CFG.notifyPolicy, 1), tenant_id: tenants.lakshmi, site_id: sites.mylapore, user_id: null, channels: ['whatsapp', 'push'], locale: 'ta', quiet_hours: toJson([{ days: [1, 2, 3, 4, 5, 6, 7], start: '21:00', end: '09:00' }]),
      quiet_min_severity_passthrough: 'high', digest_enabled: true, digest_time_local: '09:15', daily_summary: true, max_alerts_per_hour: 20, created_at: created, updated_at: ago(now, 60 * 24 * 3) },
    { id: id(CFG.notifyPolicy, 2), tenant_id: tenants.kaveri, site_id: null, user_id: null, channels: ['whatsapp', 'sms', 'push'], locale: 'en', quiet_hours: toJson([{ days: [7], start: '00:00', end: '23:59' }]),
      quiet_min_severity_passthrough: 'critical', digest_enabled: true, digest_time_local: '07:30', daily_summary: true, max_alerts_per_hour: 60, created_at: created, updated_at: created },
  );

  db.integrations.push(
    { id: id(CFG.integration, 1), tenant_id: tenants.lakshmi, kind: 'webhook', name: 'Insurer incident feed', provider: 'https', status: 'active', has_credentials: true, last_success_at: ago(now, 60 * 26), last_error: 'HTTP 503 from endpoint (3 retries)',
      config: toJson({ url: 'https://claims.newindia-assure.example/hooks/watchman', events: ['incident.created', 'evidence_pack.ready'] }), field_mapping: toJson({}), schedule_cron: null, site_id: null, created_by: id(9, 4), created_at: created, updated_at: ago(now, 60 * 2) },
    { id: id(CFG.integration, 2), tenant_id: tenants.lakshmi, kind: 'custom_api', name: 'eSSL biometric attendance', provider: 'essl', status: 'active', has_credentials: true, last_success_at: ago(now, 45), last_error: null,
      config: toJson({ base_url: 'https://essl.lakshmijewellers.in', device_ids: ['TNR-01', 'MYL-01'], category: 'biometric' }), field_mapping: toJson({ employee_code: 'staff.code', punch_time: 'attendance.at', device_id: 'attendance.device' }), schedule_cron: '*/15 * * * *', site_id: null, created_by: id(9, 4), created_at: created, updated_at: created },
    { id: id(CFG.integration, 3), tenant_id: tenants.kaveri, kind: 'tally', name: 'Tally Prime — trips & LR', provider: 'tally', status: 'active', has_credentials: true, last_success_at: ago(now, 60 * 3), last_error: null,
      config: toJson({ company: 'Kaveri Logistics Pvt Ltd', port: 9000 }), field_mapping: toJson({ VoucherNumber: 'trip.lr_number', PartyName: 'trip.client', VehicleNo: 'trip.vehicle_plate', Date: 'trip.date' }), schedule_cron: '0 * * * *', site_id: sites.peelamedu, created_by: id(9, 8), created_at: created, updated_at: created },
    { id: id(CFG.integration, 4), tenant_id: tenants.kaveri, kind: 'custom_api', name: 'Weighbridge (Essae)', provider: 'weighbridge', status: 'paused', has_credentials: true, last_success_at: ago(now, 60 * 24 * 2), last_error: 'Agent offline since yesterday 18:40',
      config: toJson({ category: 'weighbridge', serial_port: 'COM3' }), field_mapping: toJson({ ticket_no: 'ticket.number', gross_kg: 'ticket.gross', vehicle: 'ticket.plate' }), schedule_cron: null, site_id: sites.peelamedu, created_by: id(9, 8), created_at: created, updated_at: created },
    { id: id(CFG.integration, 5), tenant_id: tenants.kaveri, kind: 'webhook', name: 'Dispatch board webhook', provider: 'https', status: 'active', has_credentials: true, last_success_at: ago(now, 12), last_error: null,
      config: toJson({ url: 'https://dispatch.kaveri-logistics.in/api/watchman', events: ['alert.raised', 'vehicle.seen', 'shipment.proof_ready'] }), field_mapping: toJson({}), schedule_cron: null, site_id: null, created_by: id(9, 8), created_at: created, updated_at: created },
  );

  const run = (n: number, tenant: string, integration: string, status: string, trigger: string, minutes: number, read: number, rejected: number, errors: { row: number; error: string }[] = []): T.IntegrationRun => ({
    id: id(CFG.run, n), tenant_id: tenant, integration_id: integration, status, trigger, rows_read: read, rows_upserted: read - rejected, rows_rejected: rejected, errors: toJson(errors),
    started_at: ago(now, minutes), finished_at: status === 'running' ? null : ago(now, minutes - 1), created_at: ago(now, minutes), source_file_key: status === 'failed' || status === 'partial' ? `${tenant}/${integration}/runs/${id(CFG.run, n)}.json` : null, retry_of: null,
  });
  db.integrationRuns.push(
    run(1, tenants.lakshmi, id(18, 1), 'succeeded', 'webhook', 30, 1, 0),
    run(2, tenants.lakshmi, id(18, 1), 'succeeded', 'webhook', 95, 1, 0),
    run(3, tenants.lakshmi, id(CFG.integration, 1), 'failed', 'webhook', 120, 1, 1, [{ row: 1, error: 'HTTP 503 Service Unavailable after 3 attempts' }]),
    run(4, tenants.lakshmi, id(CFG.integration, 1), 'succeeded', 'webhook', 60 * 26, 1, 0),
    run(5, tenants.lakshmi, id(CFG.integration, 2), 'succeeded', 'schedule', 45, 38, 0),
    run(6, tenants.lakshmi, id(CFG.integration, 2), 'partial', 'schedule', 60, 41, 2, [{ row: 7, error: 'unknown employee code E-0193' }, { row: 22, error: 'punch time in the future' }]),
    run(7, tenants.kaveri, id(CFG.integration, 3), 'succeeded', 'schedule', 180, 64, 0),
    run(8, tenants.kaveri, id(CFG.integration, 4), 'failed', 'schedule', 60 * 24 * 2 - 30, 0, 0, [{ row: 0, error: 'agent offline: no heartbeat for 5 minutes' }]),
    run(9, tenants.kaveri, id(CFG.integration, 5), 'succeeded', 'webhook', 12, 1, 0),
  );

  db.apiKeys.push(
    { id: id(CFG.apiKey, 1), tenant_id: tenants.lakshmi, name: 'Insurer read-only', prefix: 'wm_live_31c9', scopes: ['alert:read', 'evidence:read'], allowed_cidrs: ['203.0.113.0/28'], site_ids: [sites.tnagar], created_by: id(9, 4), created_at: ago(now, 60 * 24 * 355), expires_at: ahead(now, 60 * 24 * 9), last_used_at: ago(now, 60 * 20), last_used_ip: '203.0.113.7', revoked_at: null, revoked_by: null, updated_at: created },
    { id: id(CFG.apiKey, 2), tenant_id: tenants.lakshmi, name: 'Old POS bridge', prefix: 'wm_live_77d0', scopes: ['integration:write'], allowed_cidrs: [], site_ids: [], created_by: id(9, 4), created_at: ago(now, 60 * 24 * 200), expires_at: ahead(now, 60 * 24 * 160), last_used_at: ago(now, 60 * 24 * 61), last_used_ip: '49.207.12.9', revoked_at: ago(now, 60 * 24 * 60), revoked_by: id(9, 4), updated_at: ago(now, 60 * 24 * 60) },
    { id: id(CFG.apiKey, 3), tenant_id: tenants.kaveri, name: 'TMS integration', prefix: 'wm_live_c0aa', scopes: ['event:read', 'vehicle:read', 'integration:write'], allowed_cidrs: ['198.51.100.0/24'], site_ids: [], created_by: id(9, 8), created_at: ago(now, 60 * 24 * 20), expires_at: ahead(now, 60 * 24 * 345), last_used_at: ago(now, 4), last_used_ip: '198.51.100.20', revoked_at: null, revoked_by: null, updated_at: created },
  );

  db.maintenance.push({
    id: id(CFG.maintenance, 1), tenant_id: tenants.lakshmi, site_id: sites.mylapore, camera_id: null, starts_at: ago(now, 30), ends_at: ahead(now, 90), reason: 'DVR hard-disk replacement by SecureTech',
    allow_critical: true, created_by: id(9, 9), cancelled_at: null, created_at: ago(now, 60 * 24), updated_at: ago(now, 60 * 24),
  });
};
