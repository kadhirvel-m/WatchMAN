/**
 * Mock gateway routes owned by the `configure` area (docs/ui-rebuild/SCREENS.md).
 *
 * Fills the contract operations the configure screens use that the core mock does not implement (recorder
 * detail/edit/delete, schedules, notification policies, escalation-chain create/read/delete, site connectors,
 * integration / run detail, site decommission) and replaces a few core handlers with fuller behaviour
 * (`{ override: true }`): site create/patch (duplicate code, plan limit, If-Match), camera patch (If-Match,
 * all fields), zones create/patch (2-point tripwires with direction), schedules list.
 */
import type * as T from '@/lib/api/types';
import { asArray, asNumber, asRecord, asString, toJson } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { audit, byQuery, findScoped, invalid, mockRoute, notFound, nowIso, paginate, problem, recordVersion, scope, type Ctx, type RouteDef } from '../kit';
import { CFG, configureStore } from './configure.fixtures';

const nid = (db: MockDb, group: number) => `00000000-0000-4000-8${String(group).padStart(3, '0')}-${String(++db.seq).padStart(12, '0')}`;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PLAN_SITE_LIMIT = 5;

/** If-Match against a row's integer version; returns a 412 response on mismatch. */
const ifMatch = (request: Request, current: number | null | undefined, what: string) => {
  const h = request.headers.get('if-match');
  return h && h.replace(/"/g, '') !== String(current ?? 0) ? problem(412, 'version_conflict', `The ${what} was changed by someone else. Reload and try again.`) : null;
};

const validWindows = (v: unknown) => asArray(v).every((w) => {
  const r = asRecord(w);
  return HHMM.test(asString(r.start)) && HHMM.test(asString(r.end)) && asArray(r.days).length > 0 && asArray(r.days).every((d) => typeof d === 'number' && d >= 1 && d <= 7);
});

const ZONE_KINDS = new Set<string>(['entrance', 'door_line', 'counter_staff', 'counter_customer', 'counter_surface', 'safe', 'workshop', 'restricted', 'staff_area', 'gate_lane', 'gate_line', 'dock', 'dock_door_line', 'yard', 'parking', 'walkway', 'perimeter', 'custom']);
const validShape = (p: unknown, shape: string) => {
  const pts = asArray(p);
  const min = shape === 'line' ? 2 : 3;
  const max = shape === 'line' ? 2 : 32;
  return pts.length >= min && pts.length <= max && pts.every((pt) => { const a = asArray(pt); return a.length === 2 && a.every((n) => typeof n === 'number' && n >= 0 && n <= 1); });
};

const policyIdsInUse = (db: MockDb, ctx: Ctx, policyId: string) => scope(db.ruleConfigs, ctx).filter((r) => r.escalation_policy_id === policyId).length;

/** Tables a P13 config version can be restored into (core handles zones + rule_configs only). */
const versionTable = (db: MockDb, type: string): { id?: string | null }[] | null =>
  type === 'zones' ? db.zones : type === 'rule_configs' ? db.ruleConfigs : type === 'schedules' ? configureStore(db).schedules : type === 'escalation_policies' ? db.escalationPolicies : type === 'notification_policies' ? db.notificationPolicies : type === 'sites' ? db.sites : null;

export const handlers: RouteDef[] = [
  // ---------------- P13 rollback (adds schedules, escalation chains, quiet hours and sites) ----------------
  mockRoute('post', '/config-versions/{id}/rollback', 'config:rollback', ({ ctx, db, params, reply }) => {
    const v = scope(db.configVersions, ctx).find((x) => String(x.id) === params.id);
    if (!v) return notFound();
    const table = versionTable(db, v.entity_type ?? '');
    if (!table) return invalid('entity type cannot be rolled back');
    const snap = { ...asRecord(v.snapshot) };
    if (v.entity_type === 'sites') delete snap.site_id;
    let row = table.find((r) => r.id === v.entity_id) as Record<string, unknown> | undefined;
    if (!row) { row = { ...snap }; (table as unknown[]).push(row); }
    const key = v.entity_type === 'sites' ? 'config_version' : 'version';
    const version = (asNumber(row[key]) ?? 0) + 1;
    Object.assign(row, snap, { [key]: version, updated_at: nowIso() }, 'deleted_at' in row ? { deleted_at: null } : {});
    recordVersion(db, ctx, v.entity_type ?? '', v.entity_type === 'sites' ? { ...(row as { id?: string }), site_id: (row as { id?: string }).id ?? null } : (row as { id?: string; site_id?: string }), 'UPDATE');
    audit(db, ctx, 'config.rollback', v.entity_type ?? '', v.entity_id ?? null, { to_version_id: v.id });
    return reply({ id: v.entity_id ?? '', tenant_id: ctx.tenantId, version, config_version: version, updated_at: nowIso() });
  }, { override: true }),

  // ---------------- sites ----------------
  mockRoute('post', '/sites', 'site:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || b.name.trim().length < 2) return invalid('name is required');
    if (typeof b.code !== 'string' || !/^[A-Za-z0-9_-]{2,16}$/.test(b.code)) return invalid('code must be 2–16 letters/digits');
    const mine = scope(db.sites, ctx).filter((s) => s.status !== 'decommissioned');
    if (mine.some((s) => s.code?.toLowerCase() === b.code!.toLowerCase())) return problem(422, 'duplicate_code', `Site code ${b.code} is already used`, 'site.duplicate_code');
    if (mine.length >= PLAN_SITE_LIMIT) return problem(402, 'plan_limit', `Your plan allows ${PLAN_SITE_LIMIT} sites. Upgrade to add more.`, 'plan.site_limit');
    const s: T.Site = {
      id: nid(db, 3), tenant_id: ctx.tenantId, name: b.name.trim(), code: b.code.toUpperCase(), kind: b.kind ?? 'shop', status: 'onboarding', connection_mode: b.connection_mode ?? 'connector', timezone: b.timezone ?? 'Asia/Kolkata',
      address: toJson(b.address ?? {}), business_hours: toJson(b.business_hours ?? { open: '10:00', close: '21:00', days: [1, 2, 3, 4, 5, 6] }), shadow_mode_until: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      upload_mbps_tested: b.upload_mbps_tested ?? null, latitude: b.latitude ?? null, longitude: b.longitude ?? null, risk_ack_signed_at: b.risk_ack_signed_at ?? null, config_version: 1, created_at: nowIso(), updated_at: nowIso(),
    };
    db.sites.push(s);
    audit(db, ctx, 'site.create', 'sites', s.id ?? null);
    return reply(s, 201);
  }, { override: true }),
  mockRoute('patch', '/sites/{id}', 'site:write', async ({ ctx, db, params, request, body, reply }) => {
    const s = findScoped(db.sites, ctx, params.id!);
    if (!s) return notFound();
    const conflict = ifMatch(request, s.config_version, 'site');
    if (conflict) return conflict;
    const b = await body();
    if (b.code !== undefined) {
      if (!/^[A-Za-z0-9_-]{2,16}$/.test(b.code)) return invalid('code must be 2–16 letters/digits');
      if (scope(db.sites, ctx).some((x) => x.id !== s.id && x.code?.toLowerCase() === b.code!.toLowerCase())) return problem(422, 'duplicate_code', `Site code ${b.code} is already used`, 'site.duplicate_code');
      s.code = b.code.toUpperCase();
    }
    if (b.name !== undefined) s.name = b.name;
    if (b.kind !== undefined) s.kind = b.kind;
    if (b.status !== undefined) s.status = b.status;
    if (b.timezone !== undefined) s.timezone = b.timezone;
    if (b.address !== undefined) s.address = toJson(b.address);
    if (b.business_hours !== undefined) s.business_hours = toJson(b.business_hours);
    if (b.connection_mode !== undefined) s.connection_mode = b.connection_mode;
    if (b.risk_ack_signed_at !== undefined) s.risk_ack_signed_at = b.risk_ack_signed_at;
    if (b.latitude !== undefined) s.latitude = b.latitude;
    if (b.longitude !== undefined) s.longitude = b.longitude;
    if (b.upload_mbps_tested !== undefined) s.upload_mbps_tested = b.upload_mbps_tested;
    s.updated_at = nowIso();
    s.config_version = (s.config_version ?? 0) + 1;
    recordVersion(db, ctx, 'sites', { ...s, site_id: s.id }, 'UPDATE');
    audit(db, ctx, 'site.update', 'sites', s.id ?? null);
    return reply(s);
  }, { override: true }),
  mockRoute('delete', '/sites/{id}', 'site:write', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.sites, ctx, params.id!);
    if (!s) return notFound();
    s.status = 'decommissioned';
    s.deleted_at = nowIso();
    s.updated_at = nowIso();
    for (const c of db.cameras.filter((x) => x.site_id === s.id)) c.analysis_enabled = false;
    audit(db, ctx, 'site.decommission', 'sites', s.id ?? null);
    return reply(undefined, 204);
  }),
  mockRoute('get', '/site-connectors', 'connector:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(configureStore(db).siteConnectors, ctx, query), query, ['site_id']), query))),

  // ---------------- recorders ----------------
  mockRoute('get', '/recorders/{id}', 'camera:read', ({ ctx, db, params, reply }) => {
    const r = findScoped(db.recorders, ctx, params.id!);
    return r ? reply(r) : notFound();
  }),
  mockRoute('patch', '/recorders/{id}', 'camera:write', async ({ ctx, db, params, request, body, reply }) => {
    const r = findScoped(db.recorders, ctx, params.id!);
    if (!r) return notFound();
    const conflict = ifMatch(request, r.config_version, 'recorder');
    if (conflict) return conflict;
    const b = await body();
    if (b.host !== undefined) {
      if (/^(127\.|0\.|169\.254\.|localhost)/i.test(b.host)) return problem(422, 'ssrf_refused', 'This address is not allowed (loopback / link-local).', 'recorder.host_refused');
      r.host = b.host;
    }
    if (b.name !== undefined) r.name = b.name;
    if (b.vendor !== undefined) r.vendor = b.vendor;
    if (b.rtsp_port !== undefined) r.rtsp_port = b.rtsp_port;
    if (b.http_port !== undefined) r.http_port = b.http_port;
    if (b.channels !== undefined) r.channels = b.channels;
    if (b.max_sessions !== undefined) r.max_sessions = b.max_sessions;
    if (b.model !== undefined) r.model = b.model;
    if (b.credentials !== undefined) {
      r.has_credentials = true;
      r.credentials_updated_at = nowIso();
      r.auth_failures = 0;
      if (r.status === 'auth_failed') r.status = 'online';
    }
    r.updated_at = nowIso();
    r.config_version = (r.config_version ?? 0) + 1;
    audit(db, ctx, b.credentials ? 'recorder.rotate_credentials' : 'recorder.update', 'recorders', r.id ?? null);
    return reply(r);
  }),
  mockRoute('delete', '/recorders/{id}', 'camera:write', ({ ctx, db, params, reply }) => {
    const r = findScoped(db.recorders, ctx, params.id!);
    if (!r) return notFound();
    db.recorders = db.recorders.filter((x) => x !== r);
    for (const c of db.cameras.filter((x) => x.recorder_id === r.id)) {
      c.recorder_id = null;
      c.analysis_enabled = false;
      c.status = 'offline';
      c.status_reason = 'Recorder removed';
    }
    audit(db, ctx, 'recorder.delete', 'recorders', r.id ?? null);
    return reply(undefined, 204);
  }),

  // ---------------- cameras ----------------
  mockRoute('patch', '/cameras/{id}', 'camera:write', async ({ ctx, db, params, request, body, reply }) => {
    const cam = findScoped(db.cameras, ctx, params.id!);
    if (!cam) return notFound();
    const conflict = ifMatch(request, cam.config_version, 'camera');
    if (conflict) return conflict;
    const b = await body();
    if (b.name !== undefined) {
      if (!b.name.trim()) return invalid('name is required');
      if (db.cameras.some((c) => c !== cam && c.site_id === cam.site_id && c.name?.toLowerCase() === b.name!.trim().toLowerCase())) return problem(409, 'conflict', 'A camera with this name already exists at the site');
      cam.name = b.name.trim();
    }
    if (b.analysis_enabled !== undefined) cam.analysis_enabled = b.analysis_enabled;
    if (b.use_main_stream !== undefined) cam.use_main_stream = b.use_main_stream;
    if (b.kind !== undefined) cam.kind = b.kind;
    if (b.analysis_fps !== undefined) cam.analysis_fps = b.analysis_fps;
    if (b.codec !== undefined) cam.codec = b.codec;
    if (b.channel !== undefined) cam.channel = b.channel;
    if (b.resolution !== undefined) cam.resolution = b.resolution;
    if (b.credentials !== undefined) cam.credentials_updated_at = nowIso();
    cam.updated_at = nowIso();
    cam.config_version = (cam.config_version ?? 0) + 1;
    audit(db, ctx, 'camera.update', 'cameras', cam.id ?? null);
    return reply(cam);
  }, { override: true }),

  // ---------------- zones (lines / tripwires) ----------------
  mockRoute('post', '/zones', 'zone:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const cam = scope(db.cameras, ctx).find((c) => c.id === b.camera_id);
    if (!cam || cam.site_id !== b.site_id) return invalid('camera_id / site_id do not match');
    const shape = b.shape_type ?? 'polygon';
    if (typeof b.name !== 'string' || !b.name.trim() || !ZONE_KINDS.has(String(b.kind)) || !validShape(b.polygon, shape)) return invalid(`Invalid zone ${String(b.name ?? '')}`);
    if (db.zones.some((z) => z.camera_id === cam.id && z.name?.toLowerCase() === b.name!.trim().toLowerCase())) return problem(409, 'conflict', 'Zone names must be unique per camera');
    const z: T.Zone = { id: nid(db, 6), tenant_id: cam.tenant_id, site_id: cam.site_id, camera_id: cam.id, name: b.name.trim(), kind: b.kind!, polygon: toJson(b.polygon), shape_type: shape, direction: b.direction ?? (shape === 'line' ? 'both' : null), enabled: b.enabled ?? true, attributes: toJson(b.attributes ?? {}), version: 1, created_by: ctx.user.id, created_at: nowIso(), updated_at: nowIso() };
    db.zones.push(z);
    recordVersion(db, ctx, 'zones', z, 'INSERT');
    audit(db, ctx, 'zone.create', 'zones', z.id ?? null);
    return reply(z, 201);
  }, { override: true }),
  mockRoute('patch', '/zones/{id}', 'zone:write', async ({ ctx, db, params, request, body, reply }) => {
    const z = findScoped(db.zones, ctx, params.id!);
    if (!z) return notFound();
    const conflict = ifMatch(request, z.version, 'zone');
    if (conflict) return conflict;
    const b = await body();
    const shape = b.shape_type ?? z.shape_type ?? 'polygon';
    if (b.polygon !== undefined && !validShape(b.polygon, shape)) return invalid(`Invalid zone ${z.name ?? ''}`);
    if (b.kind !== undefined && !ZONE_KINDS.has(String(b.kind))) return invalid('unknown zone kind');
    if (b.name !== undefined) {
      if (db.zones.some((x) => x !== z && x.camera_id === z.camera_id && x.name?.toLowerCase() === b.name!.trim().toLowerCase())) return problem(409, 'conflict', 'Zone names must be unique per camera');
      z.name = b.name.trim();
    }
    if (b.kind !== undefined) z.kind = b.kind;
    if (b.polygon !== undefined) z.polygon = toJson(b.polygon);
    if (b.shape_type !== undefined) z.shape_type = b.shape_type;
    if (b.direction !== undefined) z.direction = b.direction;
    if (b.enabled !== undefined) z.enabled = b.enabled;
    if (b.attributes !== undefined) z.attributes = toJson(b.attributes);
    z.version = (z.version ?? 0) + 1;
    z.updated_at = nowIso();
    recordVersion(db, ctx, 'zones', z, 'UPDATE');
    audit(db, ctx, 'zone.update', 'zones', z.id ?? null, { version: z.version });
    return reply(z);
  }, { override: true }),

  // ---------------- schedules ----------------
  mockRoute('get', '/schedules', 'schedule:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(configureStore(db).schedules.filter((s) => !s.deleted_at), ctx, query), query, ['site_id']), query, 200)), { override: true }),
  mockRoute('get', '/schedules/{id}', 'schedule:read', ({ ctx, db, params, reply }) => {
    const s = findScoped(configureStore(db).schedules, ctx, params.id!);
    return s && !s.deleted_at ? reply(s) : notFound();
  }),
  mockRoute('post', '/schedules', 'schedule:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || !b.name.trim()) return invalid('name is required');
    if (b.windows !== undefined && !validWindows(b.windows)) return invalid('windows need days 1–7 and HH:MM times');
    const store = configureStore(db);
    if (scope(store.schedules, ctx).some((s) => !s.deleted_at && s.name?.toLowerCase() === b.name!.trim().toLowerCase())) return problem(409, 'conflict', 'A schedule with this name already exists');
    const s: T.Schedule = { id: nid(db, CFG.schedule), tenant_id: ctx.tenantId, site_id: b.site_id ?? null, name: b.name.trim(), kind: b.kind ?? 'custom', timezone: b.timezone ?? 'Asia/Kolkata', windows: toJson(b.windows ?? []), exceptions: toJson(b.exceptions ?? []), version: 1, created_at: nowIso(), updated_at: nowIso(), deleted_at: null };
    store.schedules.push(s);
    recordVersion(db, ctx, 'schedules', s, 'INSERT');
    audit(db, ctx, 'schedule.create', 'schedules', s.id ?? null);
    return reply(s, 201);
  }),
  mockRoute('patch', '/schedules/{id}', 'schedule:write', async ({ ctx, db, params, request, body, reply }) => {
    const s = findScoped(configureStore(db).schedules, ctx, params.id!);
    if (!s || s.deleted_at) return notFound();
    const conflict = ifMatch(request, s.version, 'schedule');
    if (conflict) return conflict;
    const b = await body();
    if (b.windows !== undefined) {
      if (!validWindows(b.windows)) return invalid('windows need days 1–7 and HH:MM times');
      s.windows = toJson(b.windows);
    }
    if (b.exceptions !== undefined) s.exceptions = toJson(b.exceptions);
    if (b.name !== undefined) s.name = b.name;
    if (b.kind !== undefined) s.kind = b.kind;
    if (b.timezone !== undefined) s.timezone = b.timezone;
    s.version = (s.version ?? 0) + 1;
    s.updated_at = nowIso();
    recordVersion(db, ctx, 'schedules', s, 'UPDATE');
    audit(db, ctx, 'schedule.update', 'schedules', s.id ?? null, { version: s.version });
    return reply(s);
  }),
  mockRoute('delete', '/schedules/{id}', 'schedule:write', ({ ctx, db, params, reply }) => {
    const s = findScoped(configureStore(db).schedules, ctx, params.id!);
    if (!s || s.deleted_at) return notFound();
    const used = scope(db.ruleConfigs, ctx).filter((r) => r.schedule_id === s.id).length;
    if (used) return problem(409, 'in_use', `${used} rule(s) use this schedule. Move them to another schedule first.`, 'schedule.in_use');
    s.deleted_at = nowIso();
    audit(db, ctx, 'schedule.delete', 'schedules', s.id ?? null);
    return reply(undefined, 204);
  }),

  // ---------------- escalation chains ----------------
  mockRoute('get', '/escalation-policies/{id}', ['alert_policy:read', 'alert:read'], ({ ctx, db, params, reply }) => {
    const p = findScoped(db.escalationPolicies, ctx, params.id!);
    return p && !p.deleted_at ? reply(p) : notFound();
  }),
  mockRoute('post', '/escalation-policies', 'alert_policy:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (typeof b.name !== 'string' || !b.name.trim()) return invalid('name is required');
    const levels = asArray(b.levels).map(asRecord);
    if (!levels.length || levels.some((l, i) => (asNumber(l.after_s) ?? -1) < (i === 0 ? 0 : (asNumber(levels[i - 1]!.after_s) ?? 0) + 1))) return invalid('levels must have increasing delays');
    if (b.is_default) for (const p of scope(db.escalationPolicies, ctx)) p.is_default = false;
    const p: T.EscalationPolicy = { id: nid(db, CFG.escalation), tenant_id: ctx.tenantId, site_id: b.site_id ?? null, name: b.name.trim(), is_default: b.is_default ?? false, min_severity: b.min_severity ?? 'medium', repeat_last_level: b.repeat_last_level ?? false, levels: toJson(b.levels), version: 1, created_at: nowIso(), updated_at: nowIso() };
    db.escalationPolicies.push(p);
    recordVersion(db, ctx, 'escalation_policies', p, 'INSERT');
    audit(db, ctx, 'escalation_policy.create', 'escalation_policies', p.id ?? null);
    return reply(p, 201);
  }),
  mockRoute('patch', '/escalation-policies/{id}', 'alert_policy:write', async ({ ctx, db, params, request, body, reply }) => {
    const p = findScoped(db.escalationPolicies, ctx, params.id!);
    if (!p) return notFound();
    const conflict = ifMatch(request, p.version, 'escalation chain');
    if (conflict) return conflict;
    const b = await body();
    if (b.levels !== undefined) {
      const levels = asArray(b.levels).map(asRecord);
      if (!levels.length || levels.some((l, i) => (asNumber(l.after_s) ?? -1) < (i === 0 ? 0 : (asNumber(levels[i - 1]!.after_s) ?? 0) + 1))) return invalid('levels must have increasing delays');
      p.levels = toJson(b.levels);
    }
    if (b.name !== undefined) p.name = b.name;
    if (b.min_severity !== undefined) p.min_severity = b.min_severity;
    if (b.repeat_last_level !== undefined) p.repeat_last_level = b.repeat_last_level;
    if (b.is_default) {
      for (const x of scope(db.escalationPolicies, ctx)) x.is_default = false;
      p.is_default = true;
    }
    p.version = (p.version ?? 0) + 1;
    p.updated_at = nowIso();
    recordVersion(db, ctx, 'escalation_policies', p, 'UPDATE');
    audit(db, ctx, 'escalation_policy.update', 'escalation_policies', p.id ?? null);
    return reply(p);
  }, { override: true }),
  mockRoute('delete', '/escalation-policies/{id}', 'alert_policy:write', ({ ctx, db, params, reply }) => {
    const p = findScoped(db.escalationPolicies, ctx, params.id!);
    if (!p || p.deleted_at) return notFound();
    if (p.is_default) return problem(409, 'default_policy', 'The default chain cannot be deleted. Make another chain the default first.', 'escalation.default');
    const used = policyIdsInUse(db, ctx, p.id ?? '');
    if (used) return problem(409, 'in_use', `${used} rule(s) use this chain. Move them to another chain first.`, 'escalation.in_use');
    db.escalationPolicies = db.escalationPolicies.filter((x) => x !== p);
    audit(db, ctx, 'escalation_policy.delete', 'escalation_policies', p.id ?? null);
    return reply(undefined, 204);
  }),

  // ---------------- notification policies (quiet hours) ----------------
  mockRoute('get', '/notification-policies', 'alert_policy:read', ({ ctx, db, query, reply }) => reply(paginate(byQuery(scope(db.notificationPolicies.filter((p) => !p.deleted_at), ctx, query), query, ['site_id', 'user_id']), query))),
  mockRoute('post', '/notification-policies', 'alert_policy:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (b.site_id && scope(db.notificationPolicies, ctx).some((p) => !p.deleted_at && p.site_id === b.site_id && !p.user_id)) return problem(409, 'conflict', 'This site already has an override');
    const p: T.NotificationPolicy = { id: nid(db, CFG.notifyPolicy), tenant_id: ctx.tenantId, site_id: b.site_id ?? null, user_id: b.user_id ?? null, channels: b.channels ?? ['whatsapp'], locale: b.locale ?? null, quiet_hours: toJson(b.quiet_hours ?? []), quiet_min_severity_passthrough: b.quiet_min_severity_passthrough ?? 'critical', digest_enabled: b.digest_enabled ?? true, digest_time_local: b.digest_time_local ?? '08:00', daily_summary: b.daily_summary ?? false, max_alerts_per_hour: b.max_alerts_per_hour ?? null, created_at: nowIso(), updated_at: nowIso() };
    db.notificationPolicies.push(p);
    recordVersion(db, ctx, 'notification_policies', p, 'INSERT');
    audit(db, ctx, 'notification_policy.create', 'notification_policies', p.id ?? null);
    return reply(p, 201);
  }),
  mockRoute('patch', '/notification-policies/{id}', 'alert_policy:write', async ({ ctx, db, params, request, body, reply }) => {
    const p = findScoped(db.notificationPolicies, ctx, params.id!);
    if (!p || p.deleted_at) return notFound();
    const h = request.headers.get('if-match');
    if (h && h !== p.updated_at) return problem(412, 'version_conflict', 'These quiet hours were changed by someone else. Reload and try again.');
    const b = await body();
    if (b.quiet_hours !== undefined) {
      if (!validWindows(b.quiet_hours)) return invalid('quiet hours need days 1–7 and HH:MM times');
      p.quiet_hours = toJson(b.quiet_hours);
    }
    if (b.channels !== undefined) p.channels = b.channels;
    if (b.quiet_min_severity_passthrough !== undefined) p.quiet_min_severity_passthrough = b.quiet_min_severity_passthrough;
    if (b.digest_enabled !== undefined) p.digest_enabled = b.digest_enabled;
    if (b.digest_time_local !== undefined) p.digest_time_local = b.digest_time_local;
    if (b.daily_summary !== undefined) p.daily_summary = b.daily_summary;
    if (b.max_alerts_per_hour !== undefined) p.max_alerts_per_hour = b.max_alerts_per_hour;
    if (b.locale !== undefined) p.locale = b.locale;
    p.updated_at = nowIso();
    recordVersion(db, ctx, 'notification_policies', p, 'UPDATE');
    audit(db, ctx, 'notification_policy.update', 'notification_policies', p.id ?? null);
    return reply(p);
  }),
  mockRoute('delete', '/notification-policies/{id}', 'alert_policy:write', ({ ctx, db, params, reply }) => {
    const p = findScoped(db.notificationPolicies, ctx, params.id!);
    if (!p || p.deleted_at) return notFound();
    if (!p.site_id && !p.user_id) return problem(409, 'tenant_default', 'The business default cannot be deleted', 'notification_policy.default');
    db.notificationPolicies = db.notificationPolicies.filter((x) => x !== p);
    audit(db, ctx, 'notification_policy.delete', 'notification_policies', p.id ?? null);
    return reply(undefined, 204);
  }),

  // ---------------- integrations ----------------
  mockRoute('get', '/integrations/{id}', 'integration:read', ({ ctx, db, params, reply }) => {
    const it = findScoped(db.integrations, ctx, params.id!);
    return it ? reply(it) : notFound();
  }),
  mockRoute('patch', '/integrations/{id}', 'integration:write', async ({ ctx, db, params, request, body, reply }) => {
    const it = findScoped(db.integrations, ctx, params.id!);
    if (!it) return notFound();
    const h = request.headers.get('if-match');
    if (h && h !== it.updated_at) return problem(412, 'version_conflict', 'This connector was changed by someone else. Reload and try again.');
    const b = await body();
    if (it.kind === 'webhook' && b.config !== undefined && !/^https:\/\//.test(asString(asRecord(b.config).url))) return invalid('webhook url must be https');
    if (b.name !== undefined) it.name = b.name;
    if (b.status !== undefined) it.status = b.status;
    if (b.config !== undefined) it.config = toJson(b.config);
    if (b.field_mapping !== undefined) it.field_mapping = toJson(b.field_mapping);
    if (b.schedule_cron !== undefined) it.schedule_cron = b.schedule_cron;
    if (b.provider !== undefined) it.provider = b.provider;
    if (b.site_id !== undefined) it.site_id = b.site_id;
    if (b.credentials !== undefined) it.has_credentials = true;
    it.updated_at = nowIso();
    audit(db, ctx, b.credentials?.webhook_secret ? 'integration.rotate_secret' : 'integration.update', 'integrations', it.id ?? null);
    return reply(it);
  }, { override: true }),
  mockRoute('get', '/integration-runs/{id}', 'integration:read', ({ ctx, db, params, reply }) => {
    const r = findScoped(db.integrationRuns, ctx, params.id!);
    return r ? reply(r) : notFound();
  }),
];

