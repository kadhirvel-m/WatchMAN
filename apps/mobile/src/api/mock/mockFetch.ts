/**
 * In-process fake of gateway /api/v1 used in mock mode. It goes through the real
 * ApiClient (headers, validation, error mapping, idempotency) so mock mode exercises the
 * same code paths as production. Demo scenarios (src/demo/scenario.ts) inject the hard
 * states: read-only tenant, maintenance window, active emergency, failing lists, empty tenant.
 */
import { getScenario } from '@/demo/scenario';

import type { FetchLike } from '../client';
import { ROLES, type Alert, type Role } from '../types';
import { FACE_REJECTION_REASONS } from '../types-ext';
import {
  ALERT_EXTRA, CAMERAS, MEDIA, NOW, PARTS, PEOPLE, SITES, TENANTS, ago, ahead, bandwidth, camById, cameraQuality, dailySummary, deliveriesFor, escalationPolicy,
  escrowStatus, mockMe, recorderHealth, seedAlerts, seedCameras, seedClips, seedEvidence, seedJobs, seedThreads, siteHealth, timeseries, uid, type TenantKey,
} from './fixtures';

type MockEmergency = {
  id: string; tenant: TenantKey; action: string; scope: string; site_id: string | null; until: string; at: string; status: string; ended: boolean; reason?: string;
  callees?: { name: string; role: string; phone_last4?: string; channel: string; status: string }[]; clips_requested?: number; polls?: number;
};

type SchedException = { date: string; closed?: boolean; start?: string; end?: string; note?: string };
type MockState = {
  alerts: Alert[];
  threads: ReturnType<typeof seedThreads>;
  emergencies: Map<string, MockEmergency>;
  idempotency: Map<string, unknown>;
  surveys: Map<string, unknown>;
  prefs: unknown;
  snoozes: { id: string; tenant: TenantKey; scope: string; camera_id: string | null; rule_id: string | null; expires_at: string; created_at: string; set_by_name: string; channel: string }[];
  arm: Map<string, { armed: boolean | null; armed_at: string | null; armed_by: string | null; armed_until: string | null; reason: string | null; source: string; mode: string | null }>;
  schedules: Map<string, { exceptions: SchedException[] }>;
  shares: { id: string; tenant: TenantKey; camera_ids: string[]; label: string | null; url: string; status: string; expires_at: string; created_at: string; views: number; last_viewer_ip_masked: string | null }[];
  evidence: ReturnType<typeof seedEvidence>;
  inboxRead: Set<string>;
  sessionsRevoked: Set<string>;
  emergencyConfig: Record<TenantKey, { silent_mode: boolean; live_link_minutes: number; police_contact: { station: string | null; phone: string | null; verified: boolean } }>;
  drills: { id: string; site_id: string; status: string; scheduled_at: string; completed_at: string | null; next_due_at: string | null; steps: { key: string; ok: boolean | null; latency_s: number | null; note: string | null }[] }[];
  jobs: Map<string, unknown>;
  faceJobs: Map<string, { staff_id: string; accepted: number; pre: { index: number; reason: string }[]; worker: { index: number; reason: string }[]; created: number }>;
  live: Set<string>;
};

function fresh(): MockState {
  const alerts = seedAlerts();
  return {
    alerts,
    threads: seedThreads(alerts),
    emergencies: new Map(),
    idempotency: new Map(),
    surveys: new Map(),
    prefs: { push_enabled: true, min_push_severity: 'medium', quiet_hours: { enabled: true, start: '22:00', end: '07:00', timezone: 'Asia/Kolkata' }, locale: 'en' },
    snoozes: [
      { id: uid(11, 1), tenant: 'lakshmi', scope: 'camera', camera_id: CAMERAS[6]!.id, rule_id: null, expires_at: ahead(48), created_at: ago(72), set_by_name: 'Senthil M', channel: 'whatsapp' },
      { id: uid(11, 2), tenant: 'lakshmi', scope: 'rule', camera_id: null, rule_id: 'jewellery.staff.phone_use', expires_at: ahead(60 * 6), created_at: ago(30), set_by_name: 'Lakshmi Narayanan', channel: 'mobile' },
      { id: uid(11, 3), tenant: 'kaveri', scope: 'camera_rule', camera_id: CAMERAS[21]!.id, rule_id: 'logistics.safety.ppe_missing', expires_at: ahead(25), created_at: ago(5), set_by_name: 'Divya R', channel: 'web' },
    ],
    arm: new Map(),
    schedules: new Map(),
    shares: [],
    evidence: seedEvidence(),
    inboxRead: new Set(),
    sessionsRevoked: new Set(),
    emergencyConfig: {
      lakshmi: { silent_mode: true, live_link_minutes: 30, police_contact: { station: 'R-1 Mylapore Police Station', phone: '+91 44 2345 2601', verified: true } },
      kaveri: { silent_mode: false, live_link_minutes: 30, police_contact: { station: null, phone: null, verified: false } },
    },
    drills: [
      { id: uid(12, 1), site_id: SITES[0]!.site_id, status: 'passed', scheduled_at: ago(60 * 24 * 21), completed_at: ago(60 * 24 * 21 - 3), next_due_at: ahead(60 * 24 * 9), steps: [
        { key: 'panic_raised', ok: true, latency_s: 2.1, note: null }, { key: 'owner_notified', ok: true, latency_s: 6.4, note: null }, { key: 'live_link', ok: true, latency_s: 8.0, note: null }, { key: 'police_contact', ok: true, latency_s: 31, note: 'Drill call answered by duty officer' }, { key: 'clips_saved', ok: true, latency_s: 74, note: null },
      ] },
    ],
    jobs: new Map(),
    faceJobs: new Map(),
    live: new Set(),
  };
}

export const mockState: MockState = fresh();

export function resetMockState(): void {
  Object.assign(mockState, fresh());
}

/** Mock access tokens look like `mock.<role>` or `mock.<role>.<tenant>`. */
export const mockTokenForRole = (role: Role, tenant: TenantKey = 'lakshmi') => (tenant === 'lakshmi' ? `mock.${role}` : `mock.${role}.${tenant}`);
function principalFromAuth(header: string | null): { role: Role; tenant: TenantKey } | null {
  const m = /^Bearer mock\.([a-z_]+)(?:\.(lakshmi|kaveri))?$/.exec(header ?? '');
  const r = m?.[1];
  if (!r || !(ROLES as readonly string[]).includes(r)) return null;
  return { role: r as Role, tenant: (m?.[2] as TenantKey | undefined) ?? 'lakshmi' };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined || status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json', 'x-request-id': `req-${Math.random().toString(16).slice(2, 10)}`, ...headers },
  });
const problem = (status: number, title: string, code?: string) => json(status, { type: 'about:blank', title, status, ...(code ? { code } : {}) });

export type MockFetchOptions = { latencyMs?: number };

/** Mock "vision-worker" takes this long to finish a face enrolment job. */
export const FACE_JOB_MS = 1500;
const STAFF: Record<TenantKey, { id: string; full_name: string; designation: string; employee_code: string; face_consent: boolean }[]> = {
  lakshmi: [
    { id: uid(30, 1), full_name: 'Senthil M', designation: 'Counter sales', employee_code: 'LJ-014', face_consent: true },
    { id: uid(30, 2), full_name: 'Priya V', designation: 'Floor manager', employee_code: 'LJ-007', face_consent: true },
    { id: uid(30, 3), full_name: 'Karthik R', designation: 'Security guard', employee_code: 'LJ-021', face_consent: false },
  ],
  kaveri: [
    { id: uid(30, 11), full_name: 'Divya R', designation: 'Dock supervisor', employee_code: 'KV-102', face_consent: true },
    { id: uid(30, 12), full_name: 'Manoj K', designation: 'Loader', employee_code: 'KV-118', face_consent: false },
  ],
};

/** File names of a multipart field (web/undici FormData or React Native's `{ uri, name, type }` parts). */
function formNames(body: unknown, field: string): string[] {
  if (!body || typeof body !== 'object') return [];
  const fd = body as { getAll?: (k: string) => unknown[]; getParts?: () => { fieldName?: string; name?: string; fileName?: string }[]; _parts?: [string, unknown][] };
  const nameOf = (v: unknown) => (typeof v === 'string' ? v : ((v as { name?: string; fileName?: string } | null)?.name ?? (v as { fileName?: string } | null)?.fileName ?? 'photo.jpg'));
  if (Array.isArray(fd._parts)) return fd._parts.filter(([k]) => k === field).map(([, v]) => nameOf(v));
  if (typeof fd.getAll === 'function') return fd.getAll(field).map(nameOf);
  return [];
}

const LIST_PATHS = /^\/(alerts|alert-threads|cameras|clips|events|sites)$/;

export function createMockFetch(opts: MockFetchOptions = {}): FetchLike {
  return async (input, init) => {
    const sc = getScenario();
    const latency = sc.slow ? 2500 : opts.latencyMs;
    if (latency) await new Promise((r) => setTimeout(r, latency));
    const url = new URL(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers as HeadersInit);
    const who = principalFromAuth(headers.get('Authorization'));
    if (!who) return problem(401, 'Unauthorized');
    const { role, tenant } = who;
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const q = (k: string) => url.searchParams.get(k);
    let body: Record<string, unknown> = {};
    try {
      body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    } catch {
      return problem(400, 'Invalid JSON');
    }
    const idem = headers.get('Idempotency-Key');
    const me = mockMe(role, tenant, { billing: sc.paused ? 'paused' : sc.readOnly ? 'read_only' : sc.grace ? 'grace' : 'active' });
    const can = (p: string) => me.permissions.includes(p);
    const T = TENANTS[tenant];
    const mine = <X extends { tenant_id?: string | null; tenant?: TenantKey }>(x: X) => (x.tenant ? x.tenant === tenant : x.tenant_id === T.id);
    const siteIds = new Set(SITES.filter((s) => s.tenant === tenant).map((s) => s.site_id));

    const idemKey = `${method} ${path} ${idem}`;
    if (idem && mockState.idempotency.has(idemKey)) return json(200, mockState.idempotency.get(idemKey));
    const remember = (res: unknown, status = 200) => {
      if (idem) mockState.idempotency.set(idemKey, res);
      return json(status, res);
    };

    if (method === 'GET' && path === '/me') {
      const { user_id, ...rest } = me;
      const siteId = SITES.find((s) => s.tenant === tenant)?.site_id ?? null;
      // Banner snapshot (contract v1.2.2): emergencies in force (incl. the demo drill) and tenant maintenance windows.
      const emergencies = [...mockState.emergencies.values()]
        .filter((e) => e.tenant === tenant && !e.ended)
        .map((e) => ({ id: e.id, tenant_id: T.id, scope: e.scope ?? 'site', action: e.action, site_id: e.site_id ?? null, camera_id: null, started_at: e.at ?? ago(1), expires_at: e.until ?? null, is_drill: false }));
      if (sc.emergency && !emergencies.some((e) => e.action === 'lockdown')) emergencies.push({ id: 'em-demo', tenant_id: T.id, scope: 'site', action: 'lockdown', site_id: siteId, camera_id: null, started_at: ago(3), expires_at: ahead(45), is_drill: true });
      const maintenance = sc.maintenance ? [{ id: 'mw-site-1', tenant_id: T.id, site_id: siteId, camera_id: null, starts_at: ago(10), ends_at: ahead(50), scope: 'site', reason: 'Recorder firmware update by Sri Tech' }] : [];
      return json(200, { ...rest, id: user_id, active_emergencies: me.tenant_id ? emergencies : [], active_maintenance: me.tenant_id ? maintenance : [] });
    }
    if (headers.get('X-WM-Tenant-Id') && me.tenant_id && headers.get('X-WM-Tenant-Id') !== me.tenant_id) return problem(403, 'Tenant not permitted');
    if (method === 'GET' && path === '/status') {
      return json(200, {
        status: sc.maintenance ? 'maintenance' : 'operational',
        updated_at: ago(0),
        components: [
          { key: 'alerts', name: { en: 'Alert delivery', ta: 'எச்சரிக்கை அனுப்புதல்' }, status: 'operational' },
          { key: 'live', name: { en: 'Live view', ta: 'நேரலை காட்சி' }, status: sc.maintenance ? 'maintenance' : 'operational' },
          { key: 'ai', name: { en: 'AI verification', ta: 'AI சரிபார்ப்பு' }, status: 'operational' },
          { key: 'whatsapp', name: { en: 'WhatsApp', ta: 'வாட்ஸ்அப்' }, status: 'operational' },
        ],
        incidents: [],
        maintenance: sc.maintenance ? [{ id: 'mw-1', starts_at: ago(10), ends_at: ahead(50), reason: 'Video server upgrade — live view and playback may pause for a few minutes. Alerts are not affected.', scope: 'platform' }] : [],
      });
    }
    // Non-payment read-only (P11): every write is rejected, reads still work.
    if (sc.readOnly && method !== 'GET' && !(method === 'POST' && path === '/emergency') && !path.startsWith('/push') && !path.startsWith('/assistant')) {
      return problem(403, 'Account is read-only: payment overdue', 'tenant_read_only');
    }
    if (sc.failLists && method === 'GET' && LIST_PATHS.test(path)) return problem(503, 'Service unavailable');
    const empty = sc.empty;
    const toRow = (a: Alert) => {
      const { alert_id, acked_at, ...rest } = a;
      return { ...rest, id: alert_id, acknowledged_at: acked_at ?? null };
    };
    let m: RegExpExecArray | null;
    const id1 = () => decodeURIComponent(m![1]!);

    /* ---------------- alerts ---------------- */
    if (method === 'GET' && path === '/alerts') {
      if (!can('alert:read')) return problem(403, 'Forbidden');
      if (empty) return json(200, { items: [] });
      const status = q('status');
      const items = mockState.alerts
        .filter(mine)
        .filter((a) => (status === 'open' ? a.status === 'open' : true))
        .filter((a) => !q('site_id') || a.site_id === q('site_id'))
        .filter((a) => !q('camera_id') || a.camera_id === q('camera_id'))
        .filter((a) => !q('severity') || q('severity')!.split(',').includes(a.severity))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return json(200, { items: items.map(toRow) });
    }
    if (method === 'GET' && (m = /^\/alerts\/([^/]+)\/snapshot-url$/.exec(path))) {
      const a = mockState.alerts.find((x) => x.alert_id === id1());
      if (!a?.snapshot_key) return problem(404, 'Not Found');
      return json(200, { url: `${MEDIA}/snapshots/${a.alert_id}.jpg?sig=mock`, expires_at: ahead(5) });
    }
    if (method === 'GET' && (m = /^\/alerts\/([^/]+)$/.exec(path))) {
      const a = mockState.alerts.find((x) => x.alert_id === id1() && mine(x));
      return a ? json(200, toRow(a)) : problem(404, 'Not found');
    }
    if (method === 'POST' && (m = /^\/alerts\/([^/]+)\/(ack|false-alarm|real-incident|escalate|resolve)$/.exec(path))) {
      if (!can('alert:ack')) return problem(403, 'Forbidden');
      const a = mockState.alerts.find((x) => x.alert_id === id1());
      if (!a) return problem(404, 'Not found');
      const map = { ack: 'acknowledged', 'false-alarm': 'false_alarm', 'real-incident': 'real_incident', escalate: 'escalated', resolve: 'resolved' } as const;
      a.status = map[m[2] as keyof typeof map];
      a.acked_at = new Date().toISOString();
      a.acked_by_name = me.display_name;
      if (a.status === 'escalated') a.escalation_level = (a.escalation_level ?? 1) + 1;
      return remember(toRow(a));
    }
    if (method === 'GET' && path === '/alert-threads') {
      if (empty) return json(200, { items: [] });
      const items = mockState.threads.filter(mine).map((t) => {
        const open = mockState.alerts.some((a) => t.alert_ids.includes(a.alert_id) && a.status === 'open');
        return { ...t, status: open ? 'open' : 'acknowledged' };
      });
      return json(200, { items: items.filter((t) => !q('status') || t.status === q('status')) });
    }
    if ((m = /^\/alert-threads\/([^/]+)(\/ack)?$/.exec(path))) {
      const t = mockState.threads.find((x) => x.id === id1() && mine(x));
      if (!t) return problem(404, 'Not found');
      if (method === 'POST' && m[2]) {
        if (!can('alert:ack')) return problem(403, 'Forbidden');
        // One acknowledgement closes the escalation for the whole incident (BL-06).
        mockState.alerts.filter((a) => t.alert_ids.includes(a.alert_id) && a.status === 'open').forEach((a) => {
          a.status = 'acknowledged';
          a.acked_at = new Date().toISOString();
          a.acked_by_name = me.display_name;
        });
        t.status = 'acknowledged';
        t.acknowledged_at = new Date().toISOString();
        return remember(t);
      }
      const open = mockState.alerts.some((a) => t.alert_ids.includes(a.alert_id) && a.status === 'open');
      return json(200, { ...t, status: open ? 'open' : 'acknowledged' });
    }
    if (method === 'GET' && path === '/alert-deliveries') {
      const a = mockState.alerts.find((x) => x.alert_id === q('alert_id'));
      return json(200, { items: a ? deliveriesFor(a) : [] });
    }
    if (method === 'GET' && path === '/escalation-policies') return json(200, { items: [escalationPolicy(tenant)] });

    /* ---------------- events / search ---------------- */
    if (method === 'GET' && (m = /^\/events\/([^/]+)$/.exec(path))) {
      const a = mockState.alerts.find((x) => x.event_id === id1());
      if (!a) return problem(404, 'Not found');
      const ex = ALERT_EXTRA.get(a.alert_id);
      return json(200, {
        id: a.event_id, site_id: a.site_id, camera_id: a.camera_id, rule_id: a.rule_id, pack: a.rule_id.split('.').slice(0, 2).join('.'), severity: a.severity,
        started_at: a.event_started_at, ended_at: null, detected_at: a.created_at, confidence: 0.82, caption: ex?.reason ?? null,
        verification_status: a.verification_status, verification: ex?.score != null ? { status: 'verified', provider: ex.provider, model: 'gemini-2.5-flash', score: ex.score, reason: ex.reason } : { status: a.verification_status, provider: null, model: null, score: null, reason: ex?.reason ?? null },
        snapshot_key: a.snapshot_key,
      });
    }
    if (method === 'GET' && path === '/events') {
      if (empty) return json(200, { items: [] });
      const words = (q('q') ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
      const items = mockState.alerts
        .filter(mine)
        .filter((a) => !q('site_id') || a.site_id === q('site_id'))
        .filter((a) => !q('camera_id') || a.camera_id === q('camera_id'))
        .filter((a) => !q('severity') || q('severity')!.split(',').includes(a.severity))
        .filter((a) => !words.length || words.some((w) => `${a.title.en} ${a.title.ta ?? ''} ${a.camera_name} ${a.rule_id}`.toLowerCase().includes(w)))
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map((a) => ({ id: a.event_id, site_id: a.site_id, camera_id: a.camera_id, rule_id: a.rule_id, severity: a.severity, started_at: a.event_started_at, detected_at: a.created_at, confidence: ALERT_EXTRA.get(a.alert_id)?.score ?? 0.7, caption: a.title.en, verification_status: a.verification_status, snapshot_key: a.snapshot_key }));
      return json(200, { items, next_cursor: null });
    }
    if (method === 'POST' && path === '/search/appearance') {
      const cams = CAMERAS.filter((c) => siteIds.has(c.site_id)).slice(0, 8);
      return json(200, {
        query_id: 'q-1', kind: body.kind ?? 'person', took_ms: 412,
        results: cams.slice(0, 6).map((c, i) => ({ event_id: uid(3, 200 + i), camera_id: c.id, camera_name: c.name, at: ago(20 + i * 47), score: Math.round((0.94 - i * 0.07) * 100) / 100, snapshot_url: `${MEDIA}/snapshots/${c.id}.jpg`, caption: i % 2 ? 'Person, red shirt, backpack' : 'Person, red top, carrying bag' })),
      });
    }

    /* ---------------- cameras / live / playback ---------------- */
    if (method === 'GET' && path === '/cameras') {
      if (empty) return json(200, { items: [] });
      return json(200, {
        items: seedCameras(tenant)
          .filter((c) => !q('site_id') || c.site_id === q('site_id'))
          .map(({ camera_id, reason, analysed, ...c }) => ({ ...c, id: camera_id, status_reason: reason ?? null, analysis_enabled: analysed })),
      });
    }
    if (method === 'GET' && (m = /^\/cameras\/([^/]+)\/snapshot$/.exec(path))) return json(200, { url: `${MEDIA}/snapshots/${id1()}.jpg?t=${Date.now()}`, captured_at: new Date().toISOString() });
    if (method === 'POST' && (m = /^\/cameras\/([^/]+)\/live-sessions$/.exec(path))) {
      if (!can('camera:live_view')) return problem(403, 'Forbidden');
      if (sc.maintenance) return problem(503, 'Live view paused for maintenance');
      const cam = camById(id1());
      if (!cam) return problem(404, 'Not found');
      const sid = `ls-${cam.id.slice(-4)}-${mockState.live.size + 1}`;
      mockState.live.add(sid);
      const offline = cam.status === 'offline';
      const weak = cam.status === 'degraded';
      return remember({
        session_id: sid, camera_id: cam.id, mode: offline || weak ? 'snapshot' : 'hls', quality: body.quality ?? 'sub', url: `${MEDIA}/live/${cam.id}/index.m3u8?sig=mock`,
        started_at: new Date().toISOString(), expires_at: ahead(5), ttl_seconds: 300, max_seconds: Number(body.max_seconds ?? 300), viewers: 1 + (cam.ch % 2),
        fallback: offline ? { reason: 'camera_offline', refresh_seconds: 10, snapshot_url: null } : weak ? { reason: 'bandwidth', refresh_seconds: 5, snapshot_url: `${MEDIA}/snapshots/${cam.id}.jpg` } : null,
      }, 201);
    }
    if (method === 'DELETE' && (m = /^\/cameras\/([^/]+)\/live-sessions\/([^/]+)$/.exec(path))) {
      mockState.live.delete(decodeURIComponent(m[2]!));
      return json(204, undefined);
    }
    if (method === 'GET' && (m = /^\/cameras\/([^/]+)\/recordings$/.exec(path))) {
      const cam = camById(id1());
      const from = Date.parse(q('from') ?? ago(60 * 24));
      const to = Date.parse(q('to') ?? ago(0));
      const evs = mockState.alerts.filter((a) => a.camera_id === cam?.id && Date.parse(a.created_at) >= from && Date.parse(a.created_at) <= to);
      const gapStart = from + (to - from) * 0.62;
      return json(200, {
        camera_id: id1(), from: new Date(from).toISOString(), to: new Date(to).toISOString(), retention_days: 30, earliest_available_at: ago(60 * 24 * 30),
        segments: [{ start: new Date(from).toISOString(), end: new Date(gapStart).toISOString(), quality: 'main' }, { start: new Date(gapStart + 22 * 60_000).toISOString(), end: new Date(to).toISOString(), quality: 'main' }],
        gaps: [{ start: new Date(gapStart).toISOString(), end: new Date(gapStart + 22 * 60_000).toISOString(), reason: 'offline' }],
        events: [
          ...evs.map((a) => ({ id: a.event_id, at: a.created_at, rule_id: a.rule_id, severity: a.severity, alert_id: a.alert_id })),
          { id: uid(3, 900), at: new Date(from + (to - from) * 0.3).toISOString(), rule_id: 'jewellery.counter.unattended', severity: 'medium', alert_id: null },
          { id: uid(3, 901), at: new Date(from + (to - from) * 0.8).toISOString(), rule_id: 'jewellery.staff.phone_use', severity: 'low', alert_id: null },
        ],
      });
    }
    if (method === 'POST' && (m = /^\/cameras\/([^/]+)\/playback$/.exec(path))) {
      if (sc.maintenance) return problem(503, 'Playback paused for maintenance');
      const from = String(body.from);
      const to = String(body.to);
      return remember({ playback_id: `pb-${id1().slice(-4)}`, camera_id: id1(), format: 'hls', from, to, url: `${MEDIA}/playback/${id1()}.m3u8?sig=mock`, expires_at: ahead(10), ttl_seconds: 600, coverage_ratio: 0.93, gaps: [] });
    }
    if (method === 'POST' && (m = /^\/cameras\/([^/]+)\/reconnect$/.exec(path))) return json(202, { status: 'reconnecting' });

    /* ---------------- sites / health ---------------- */
    if (method === 'GET' && path === '/sites') {
      if (empty) return json(200, { items: [] });
      return json(200, { items: SITES.filter((s) => s.tenant === tenant).map((s) => ({ id: s.site_id, name: s.name, code: s.code, kind: T.vertical === 'jewellery' ? 'showroom' : 'warehouse', status: 'active', timezone: 'Asia/Kolkata', city: s.city, latitude: s.lat, longitude: s.lng })) });
    }
    if (method === 'GET' && (m = /^\/sites\/([^/]+)\/health$/.exec(path))) return json(200, siteHealth(id1()));
    if (method === 'GET' && (m = /^\/sites\/([^/]+)\/bandwidth$/.exec(path))) return json(200, bandwidth(id1()));
    if ((m = /^\/sites\/([^/]+)\/arm-state$/.exec(path))) {
      const sid = id1();
      if (method === 'PUT') {
        if (!can('schedule:write')) return problem(403, 'Forbidden');
        const action = String(body.action ?? '');
        if (!['arm', 'disarm', 'extend', 'schedule'].includes(action)) return problem(422, 'action must be arm, disarm, extend or schedule');
        const via = typeof body.source === 'string' ? body.source : 'web';
        const reason = typeof body.reason === 'string' && body.reason ? body.reason : `${action} via ${via}`;
        const until = typeof body.until === 'string' ? body.until : null;
        const prev = mockState.arm.get(sid);
        if (action === 'schedule') mockState.arm.delete(sid);
        else if (action === 'extend') {
          if (!prev || prev.armed === null || !until) return problem(422, 'there is no arm override to extend');
          mockState.arm.set(sid, { ...prev, armed_until: until, reason });
        } else {
          const armed = action === 'arm';
          mockState.arm.set(sid, { armed, armed_at: new Date().toISOString(), armed_by: me.user_id, armed_until: until, reason, source: via, mode: armed ? (typeof body.mode === 'string' ? body.mode : 'manual') : null });
        }
      }
      // T. Nagar (site 2) starts with a WhatsApp arm override; the others follow their schedule.
      const cur = mockState.arm.get(sid) ?? (sid === SITES[1]!.site_id ? { armed: true, armed_at: ago(60 * 3), armed_by: null, armed_until: ahead(60 * 14), reason: 'armed via whatsapp', source: 'whatsapp', mode: 'night' } : null);
      const state = cur === null || cur.armed === null ? 'schedule' : cur.armed ? 'armed' : 'disarmed';
      return json(200, {
        site_id: sid, tenant_id: T.id, state, armed: cur?.armed ?? null, mode: cur?.mode ?? null, armed_at: cur?.armed_at ?? null, armed_by: cur?.armed_by ?? null,
        armed_until: cur?.armed_until ?? null, reason: cur?.reason ?? null, source: cur ? cur.source : 'schedule', version: cur?.armed_at ? Date.parse(cur.armed_at) : 1,
      });
    }
    if (method === 'GET' && (m = /^\/sites\/([^/]+)\/checklists$/.exec(path))) {
      const cams = CAMERAS.filter((c) => c.site_id === id1());
      return json(200, {
        site_id: id1(), auto_arm: true, auto_arm_after_hours: 10, opening_report: true, shutter_camera_ids: cams.slice(0, 1).map((c) => c.id), shutter_open_grace_min: 30, updated_at: ago(60 * 24 * 4),
        closing_items: [
          { key: 'trays_in_safe', label: { en: 'All trays back in the safe', ta: 'அனைத்து தட்டுகளும் பெட்டகத்தில்' }, enabled: true, camera_id: cams[1]?.id ?? null },
          { key: 'safe_closed', label: { en: 'Strong room door closed', ta: 'பாதுகாப்பு அறை கதவு மூடப்பட்டது' }, enabled: true, camera_id: cams[3]?.id ?? null },
          { key: 'shutter_down', label: { en: 'Shutter fully down', ta: 'ஷட்டர் முழுமையாக கீழே' }, enabled: true, camera_id: cams[0]?.id ?? null },
          { key: 'lights_off', label: { en: 'Showroom lights off', ta: 'ஷோரூம் விளக்குகள் அணைக்கப்பட்டன' }, enabled: true, camera_id: cams[4]?.id ?? null },
          { key: 'counter_clear', label: { en: 'Counters clear of stock', ta: 'கவுண்டர்களில் பொருட்கள் இல்லை' }, enabled: true, camera_id: cams[2]?.id ?? null },
        ],
      });
    }
    if (method === 'GET' && path === '/checklist-runs') {
      const sid = q('site_id') ?? SITES.find((s) => s.tenant === tenant)!.site_id;
      const items = (label: string, ta: string, key: string, result: 'pass' | 'fail' | 'unknown', note: string | null = null) => ({ key, label: { en: label, ta }, result, note, snapshot_url: `${MEDIA}/snapshots/${key}.jpg` });
      return json(200, {
        items: empty ? [] : [
          { id: uid(13, 1), site_id: sid, kind: 'closing', status: 'failed', shutter_state: 'closed', started_at: ago(60 * 14 + 18), completed_at: ago(60 * 14 + 16), by_name: 'Auto (shutter closed 21:42)', items: [
            items('All trays back in the safe', 'அனைத்து தட்டுகளும் பெட்டகத்தில்', 'trays_in_safe', 'pass'),
            items('Strong room door closed', 'பாதுகாப்பு அறை கதவு மூடப்பட்டது', 'safe_closed', 'pass'),
            items('Shutter fully down', 'ஷட்டர் முழுமையாக கீழே', 'shutter_down', 'pass'),
            items('Showroom lights off', 'ஷோரூம் விளக்குகள் அணைக்கப்பட்டன', 'lights_off', 'fail', 'Billing desk lights still on at 21:44'),
            items('Counters clear of stock', 'கவுண்டர்களில் பொருட்கள் இல்லை', 'counter_clear', 'pass'),
          ] },
          { id: uid(13, 2), site_id: sid, kind: 'opening', status: 'passed', shutter_state: 'open', started_at: ago(60 * 3 + 23), completed_at: ago(60 * 3 + 22), by_name: 'Senthil M', items: [items('Shutter opened by staff', 'ஊழியர் ஷட்டரைத் திறந்தார்', 'opened_by', 'pass', 'Opened at 10:07 by Senthil M')] },
          { id: uid(13, 3), site_id: sid, kind: 'closing', status: 'passed', shutter_state: 'closed', started_at: ago(60 * 38), completed_at: ago(60 * 38 - 2), by_name: 'Auto (shutter closed 21:15)', items: [items('All trays back in the safe', 'அனைத்து தட்டுகளும் பெட்டகத்தில்', 'trays_in_safe', 'pass'), items('Strong room door closed', 'பாதுகாப்பு அறை கதவு மூடப்பட்டது', 'safe_closed', 'pass')] },
        ],
      });
    }
    if (method === 'GET' && path === '/recorders') return json(200, { items: SITES.filter((s) => s.tenant === tenant && (!q('site_id') || s.site_id === q('site_id'))).map((s, i) => ({ id: uid(6, SITES.indexOf(s) + 1), site_id: s.site_id, name: `DVR ${s.code}`, vendor: tenant === 'kaveri' ? 'dahua' : 'hikvision', model: tenant === 'kaveri' ? 'XVR5108HS' : 'DS-7208HQHI', channels: 8, status: s.site_id === SITES[1]!.site_id ? 'degraded' : 'online', host: `10.8.${i}.10` })) });
    if (method === 'GET' && (m = /^\/recorders\/([^/]+)\/health$/.exec(path))) return json(200, recorderHealth(id1()));
    if (method === 'GET' && path === '/escrow') return json(200, escrowStatus(tenant));
    if (method === 'GET' && path === '/escrow/objects') {
      const cams = CAMERAS.filter((c) => siteIds.has(c.site_id));
      return json(200, { items: Array.from({ length: 8 }, (_, i) => ({ id: `eo-${i}`, kind: i < 2 ? 'alert_clip' : 'armed_keyframe', camera_id: cams[i % cams.length]!.id, camera_name: cams[i % cams.length]!.name, at: ago(i * 7 + 1), sha256: `a1b2c3d4e5f6${String(i).padStart(4, '0')}9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0f9e`, size_bytes: i < 2 ? 6_100_000 : 84_000, locked_until: ahead(60 * 24 * 30), alert_id: i < 2 ? uid(1, 8) : null })) });
    }
    if (method === 'GET' && path === '/analytics/cameras/quality') return json(200, { ...cameraQuality(tenant), from: ago(60 * 24), to: ago(0), tenant_id: T.id, timezone: 'Asia/Kolkata' });
    if (method === 'GET' && path === '/dashboard') {
      const open = mockState.alerts.filter((a) => mine(a) && a.status === 'open');
      const by: Record<string, number> = {};
      open.forEach((a) => (by[a.severity] = (by[a.severity] ?? 0) + 1));
      const cams = seedCameras(tenant);
      const bs: Record<string, number> = {};
      cams.forEach((c) => (bs[c.status] = (bs[c.status] ?? 0) + 1));
      return json(200, {
        alerts: { last_24h: empty ? 0 : tenant === 'lakshmi' ? 29 : 22, open_by_severity: empty ? {} : by, open_total: empty ? 0 : open.length },
        cameras: { by_status: bs, total: cams.length }, events_24h: 412, generated_at: new Date().toISOString(), sites: { total: siteIds.size },
        tenant: { id: T.id, name: T.name, status: sc.readOnly ? 'read_only' : 'active', vertical: T.vertical }, vehicles_on_site: tenant === 'kaveri' ? 7 : null,
        active_emergencies: [...mockState.emergencies.values()].filter((e) => !e.ended && e.tenant === tenant).map((e) => ({ action: e.action, id: e.id, reason: e.reason ?? null, site_id: e.site_id, until: e.until })),
      });
    }
    if (method === 'GET' && path === '/analytics/alerts/timeseries') {
      const from = Date.parse(q('from') ?? ago(60 * 24));
      const to = Date.parse(q('to') ?? ago(0));
      return json(200, timeseries(empty ? [] : mockState.alerts.filter(mine), from, to, (q('bucket') as 'hour' | 'day') ?? 'hour'));
    }
    if (method === 'GET' && path === '/reports/summary') return json(200, dailySummary(q('site_id'), tenant));

    /* ---------------- clips / evidence / shares ---------------- */
    if (method === 'GET' && path === '/clips') {
      if (empty) return json(200, { items: [] });
      return json(200, { items: seedClips(mockState.alerts).filter((c) => c.tenant === tenant).filter((c) => !q('camera_id') || c.camera_id === q('camera_id')).map(({ clip_id, tenant: _t, ...c }) => ({ ...c, id: clip_id })), next_cursor: null });
    }
    if (method === 'POST' && path === '/clips') return remember({ id: uid(7, 999), status: 'pending' }, 202);
    if (method === 'GET' && (m = /^\/clips\/([^/]+)\/url$/.exec(path))) return json(200, { url: `${MEDIA}/clips/${m[1]}.mp4?sig=mock`, expires_at: ahead(5) });
    if (method === 'GET' && path === '/evidence-packs') return json(200, { items: mockState.evidence.filter(mine).map(({ pack_id, tenant: _t, ...p }) => ({ ...p, id: pack_id })) });
    if (method === 'POST' && path === '/evidence-packs') {
      if (!can('evidence:create')) return problem(403, 'Forbidden');
      if (!body.title || !Array.isArray(body.clip_ids)) return problem(422, 'Validation failed');
      const row = { pack_id: uid(10, mockState.evidence.length + 1), tenant, title: String(body.title), case_ref: (body.case_ref as string) ?? null, status: 'building', clip_ids: body.clip_ids as string[], event_ids: (body.event_ids as string[]) ?? [], legal_hold: !!body.legal_hold, manifest_sha256: null, sealed_at: null, created_at: new Date().toISOString() };
      mockState.evidence.unshift(row);
      const { pack_id, tenant: _t, ...out } = row;
      return remember({ ...out, id: pack_id }, 201);
    }
    if (method === 'GET' && path === '/live-shares') return json(200, { items: mockState.shares.filter(mine).filter((s) => s.status === 'active').map(({ tenant: _t, ...s }) => s) });
    if (method === 'POST' && path === '/live-shares') {
      if (!can('clip:export')) return problem(403, 'Forbidden');
      const mins = Number(body.expires_minutes);
      if (!Array.isArray(body.camera_ids) || !body.camera_ids.length || !(mins >= 5 && mins <= 120)) return problem(422, 'Validation failed');
      const row = { id: uid(14, mockState.shares.length + 1), tenant, camera_ids: body.camera_ids as string[], label: (body.label as string) ?? null, url: `https://watchman.in/s/${Math.random().toString(36).slice(2, 10)}`, status: 'active', expires_at: ahead(mins), created_at: new Date().toISOString(), views: 0, last_viewer_ip_masked: null };
      mockState.shares.unshift(row);
      const { tenant: _t, ...out } = row;
      return remember({ ...out, tenant_id: T.id, created_by: me.user_id, revoked_at: null }, 201);
    }
    if (method === 'DELETE' && (m = /^\/live-shares\/([^/]+)$/.exec(path))) {
      const s = mockState.shares.find((x) => x.id === id1());
      if (!s) return problem(404, 'Not found');
      s.status = 'revoked';
      return json(200, { id: s.id, status: 'revoked' });
    }

    /* ---------------- schedules / snoozes ---------------- */
    if (method === 'GET' && path === '/schedules') {
      return json(200, {
        items: SITES.filter((s) => s.tenant === tenant && (!q('site_id') || s.site_id === q('site_id'))).map((s, i) => ({
          id: uid(15, i + 1 + (tenant === 'kaveri' ? 10 : 0)), name: `${s.name} hours`, kind: 'business_hours', site_id: s.site_id, timezone: 'Asia/Kolkata',
          windows: [{ days: [1, 2, 3, 4, 5, 6], start: '10:00', end: '21:00' }, { days: [7], start: '11:00', end: '20:00' }],
          exceptions: mockState.schedules.get(s.site_id)?.exceptions ?? [{ date: new Date(NOW + 86_400_000 * 9).toISOString().slice(0, 10), closed: true, note: 'Pongal' }],
        })),
      });
    }
    if (method === 'PATCH' && (m = /^\/schedules\/([^/]+)$/.exec(path))) {
      if (!can('schedule:write')) return problem(403, 'Forbidden');
      const idx = Number(id1().slice(-2)) - 1 - (tenant === 'kaveri' ? 10 : 0);
      const site = SITES.filter((s) => s.tenant === tenant)[idx];
      if (!site) return problem(404, 'Not found');
      mockState.schedules.set(site.site_id, { exceptions: (body.exceptions as SchedException[] | undefined) ?? [] });
      return remember({ id: id1(), ok: true });
    }
    if (method === 'GET' && path === '/snoozes') return json(200, { items: mockState.snoozes.filter(mine).filter((s) => Date.parse(s.expires_at) > Date.now()).filter((s) => !q('camera_id') || s.camera_id === q('camera_id')).map(({ tenant: _t, ...s }) => ({ ...s, tenant_id: T.id })) });
    if (method === 'POST' && path === '/snoozes') {
      const ruleCritical = typeof body.rule_id === 'string' && /(fire|safe_opening|tamper|intrusion)/.test(body.rule_id);
      // BL-04: critical rules cannot be snoozed by Viewer roles.
      if (role === 'viewer' && ruleCritical) return problem(403, 'Viewers cannot snooze critical rules', 'critical_snooze_forbidden');
      const mins = Number(body.minutes);
      if (!(mins > 0 && mins <= 60 * 24)) return problem(422, 'Validation failed');
      const row = { id: uid(11, mockState.snoozes.length + 10), tenant, scope: String(body.scope), camera_id: (body.camera_id as string) ?? null, rule_id: (body.rule_id as string) ?? null, expires_at: ahead(mins), created_at: new Date().toISOString(), set_by_name: me.display_name, channel: 'mobile' };
      mockState.snoozes.unshift(row);
      return remember({ ...row, tenant_id: T.id }, 201);
    }
    if (method === 'DELETE' && (m = /^\/snoozes\/([^/]+)$/.exec(path))) {
      mockState.snoozes = mockState.snoozes.filter((s) => s.id !== id1());
      return json(204, undefined);
    }

    /* ---------------- emergency / robbery mode / deterrence ---------------- */
    if (method === 'GET' && path === '/emergency') {
      for (const p of mockState.emergencies.values()) {
        if (p.action !== 'panic' || p.ended || !p.callees) continue;
        p.polls = (p.polls ?? 0) + 1;
        if (p.polls >= 2 && p.callees[0]) p.callees[0].status = 'answered';
        if (p.polls >= 3 && p.callees[1]) p.callees[1].status = 'calling';
        if (p.polls >= 3) p.status = 'acknowledged';
      }
      const includeEnded = q('include_ended') === 'true';
      const rows = [...mockState.emergencies.values()].filter((e) => e.tenant === tenant && (includeEnded || !e.ended));
      if (sc.emergency && !rows.some((r) => r.action === 'lockdown')) rows.push({ id: 'em-demo', tenant, action: 'lockdown', scope: 'site', site_id: SITES.find((s) => s.tenant === tenant)!.site_id, until: ahead(45), at: ago(3), status: 'active', ended: false, reason: 'Robbery mode drill' });
      return json(200, { items: rows.map(({ ended: _e, tenant: _t, polls: _p, ...r }) => r) });
    }
    if (method === 'POST' && path === '/emergency') {
      const action = String(body.action);
      const perm = 'emergency:trigger';
      if (!can(perm)) return problem(403, 'Forbidden');
      if (typeof body.reason !== 'string' || body.reason.length < 3) return problem(422, 'Validation failed');
      const id = `em-${mockState.emergencies.size + 1}`;
      const p = PEOPLE[tenant];
      const row: MockEmergency = {
        id, tenant, action, scope: String(body.scope), site_id: (body.site_id as string | undefined) ?? null, until: ahead(Number(body.duration_minutes ?? 60)), at: new Date().toISOString(),
        status: action === 'panic' ? 'calling' : 'active', ended: false, reason: body.reason,
        ...(action === 'panic'
          ? { callees: [
              { name: `Owner (${p[0]!.name.split(' ')[0]})`, role: 'tenant_owner', phone_last4: p[0]!.last4, channel: 'voice', status: 'calling' },
              { name: `Manager (${p[1]!.name.split(' ')[0]})`, role: 'site_manager', phone_last4: p[1]!.last4, channel: 'voice', status: 'queued' },
              ...(mockState.emergencyConfig[tenant].police_contact.verified ? [{ name: mockState.emergencyConfig[tenant].police_contact.station ?? 'Police', role: 'police', channel: 'voice', status: 'queued' }] : []),
              { name: 'WatchMAN support desk', role: 'support', channel: 'voice', status: 'queued' },
            ], clips_requested: CAMERAS.filter((c) => c.site_id === body.site_id).length || 5, polls: 0 }
          : {}),
      };
      mockState.emergencies.set(id, row);
      const { ended: _e, polls: _p, tenant: _t, ...out } = row;
      if (idem) mockState.idempotency.set(idemKey, out);
      return json(201, out);
    }
    if (method === 'DELETE' && (m = /^\/emergency\/([^/]+)$/.exec(path))) {
      const row = mockState.emergencies.get(id1());
      if (!row) return problem(404, 'Not found');
      row.ended = true;
      row.status = row.action === 'panic' ? 'cancelled' : 'ended';
      return json(200, { id: row.id, status: row.status });
    }
    if (path === '/emergency/config') {
      if (method === 'PUT') {
        if (!can('emergency:trigger')) return problem(403, 'Forbidden');
        Object.assign(mockState.emergencyConfig[tenant], body);
      }
      const cfg = mockState.emergencyConfig[tenant];
      return json(200, { ...cfg, tenant_id: T.id, updated_at: ago(60 * 24 * 2), panic_inputs: [{ id: 'pi-1', kind: 'dvr_alarm_in', label: 'Under Counter 1', site_id: SITES.find((s) => s.tenant === tenant)!.site_id, input: 1, recorder_id: uid(6, 1), last_tested_at: ago(60 * 24 * 21) }, { id: 'pi-2', kind: 'wireless_button', label: 'Cash desk (wireless)', site_id: SITES.find((s) => s.tenant === tenant)!.site_id, input: null, recorder_id: null, last_tested_at: null }] });
    }
    if (method === 'GET' && path === '/emergency/drills') return json(200, { items: mockState.drills.map((d) => ({ ...d, tenant_id: T.id })) });
    if (method === 'POST' && path === '/emergency/drills') {
      const row = { id: uid(12, mockState.drills.length + 1), site_id: String(body.site_id), status: 'running', scheduled_at: new Date().toISOString(), completed_at: null, next_due_at: ahead(60 * 24 * 30), steps: [{ key: 'panic_raised', ok: true, latency_s: 1.8, note: null }, { key: 'owner_notified', ok: null, latency_s: null, note: null }, { key: 'live_link', ok: null, latency_s: null, note: null }, { key: 'police_contact', ok: null, latency_s: null, note: null }, { key: 'clips_saved', ok: null, latency_s: null, note: null }] };
      mockState.drills.unshift(row);
      return remember({ ...row, tenant_id: T.id }, 201);
    }
    if (method === 'GET' && path === '/deterrence/messages') return json(200, { items: [
      { id: 'dm-1', label: { en: 'Recorded warning: you are being recorded (Tamil)', ta: 'பதிவு எச்சரிக்கை: நீங்கள் பதிவு செய்யப்படுகிறீர்கள் (தமிழ்)' }, language: 'ta', duration_s: 8 },
      { id: 'dm-2', label: { en: 'Recorded warning: police have been called (English)', ta: 'பதிவு எச்சரிக்கை: காவல்துறை அழைக்கப்பட்டது (ஆங்கிலம்)' }, language: 'en', duration_s: 7 },
      { id: 'dm-3', label: { en: 'Siren + strobe (20 s)', ta: 'சைரன் + ஒளி (20 வி)' }, language: 'none', duration_s: 20 },
    ] });
    if (method === 'POST' && (m = /^\/deterrence\/outputs\/([^/]+)\/trigger$/.exec(path))) {
      if (!can('emergency:trigger')) return problem(403, 'Forbidden');
      return remember({ trigger_id: `dt-${Date.now() % 10000}`, output_id: id1(), status: 'playing', triggered_at: new Date().toISOString(), cooldown_until: ahead(2), message_id: body.message_id ?? null });
    }

    /* ---------------- assistant ---------------- */
    if (method === 'POST' && path === '/assistant/query') {
      const isVoice = typeof init.body !== 'string';
      const locale = !isVoice && (body.locale as string) === 'ta' ? 'ta' : 'en';
      const text = isVoice ? '' : String(body.text ?? '');
      const ta = locale === 'ta';
      const open = mockState.alerts.filter((a) => mine(a) && a.status === 'open');
      const top = open[0];
      const arm = /arm|close|late|holiday|deepavali|pongal|மூட|விடுமுறை/i.test(text);
      return json(200, {
        conversation_id: 'conv-1',
        locale,
        answer: arm
          ? ta
            ? 'சரி — இன்று தி. நகர் ஷோரூம் இரவு 10 மணி வரை திறந்திருக்கும் என அமைக்கட்டுமா? அதன் பிறகு தானாக ஆயுதமாக்கப்படும். உறுதிப்படுத்த "ஆம்" என்று அனுப்பவும்.'
            : 'OK — shall I set T. Nagar Showroom open until 10:00 pm today? It will arm automatically after that. Reply "yes" to confirm. (Nothing changes until you confirm; an audit entry is written.)'
          : ta
            ? `இப்போது ${open.length} திறந்த எச்சரிக்கைகள் உள்ளன. மிக சமீபத்தியது: ${top?.title.ta ?? '—'} (${top?.camera_name ?? ''}, 4 நிமிடங்களுக்கு முன்). AI 91% உறுதியுடன் சரிபார்த்தது.`
            : `${isVoice ? 'Got your voice note. ' : ''}There are ${open.length} open alerts right now. Most recent: ${top?.title.en ?? '—'} (${top?.camera_name ?? ''}, 4 min ago), verified by AI at 91%. Event ref ${top?.event_id?.slice(-6) ?? ''}.`,
        parts: arm ? [] : [{ type: 'image', url: `${MEDIA}/snapshots/${top?.alert_id ?? 'a1'}.jpg`, caption: top?.camera_name ?? 'Snapshot' }],
      });
    }

    /* ---------------- notifications / account ---------------- */
    if (method === 'POST' && path === '/push/subscriptions') {
      if (!['expo', 'fcm', 'apns'].includes(String(body.platform)) || !body.token) return problem(422, 'Validation failed');
      return json(201, { id: 'sub-1', platform: body.platform });
    }
    if (method === 'DELETE' && path === '/push/subscriptions') return json(204, undefined);
    if (method === 'GET' && path === '/notification-settings') return json(200, mockState.prefs);
    if (method === 'PUT' && path === '/notification-settings') {
      mockState.prefs = body;
      return json(200, body);
    }
    if (method === 'GET' && path === '/me/notifications') {
      const l = tenant === 'lakshmi';
      const rows = [
        { id: 'n1', kind: 'alert', title: l ? { en: 'Customer alone with open tray', ta: 'திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக' } : { en: 'Smoke detected near Dock 3', ta: 'டாக் 3 அருகில் புகை கண்டறியப்பட்டது' }, body: { en: l ? 'T. Nagar Showroom · critical' : 'Peelamedu Warehouse · critical', ta: l ? 'தி. நகர் ஷோரூம் · மிக முக்கியம்' : 'பீளமேடு கிடங்கு · மிக முக்கியம்' }, link: null, alert_id: uid(l ? 1 : 2, l ? 1 : 101), created_at: ago(4) },
        { id: 'n2', kind: 'escalation', title: { en: 'Escalated to level 2', ta: 'நிலை 2-க்கு உயர்த்தப்பட்டது' }, body: { en: 'Nobody acknowledged "Tray out for 14 min" in 2 min', ta: '"தட்டு 14 நிமிடம் வெளியே" 2 நிமிடத்தில் யாரும் ஏற்கவில்லை' }, link: null, alert_id: uid(1, 2), created_at: ago(5) },
        { id: 'n3', kind: 'camera', title: { en: 'Locker camera view blocked', ta: 'லாக்கர் கேமரா காட்சி மறைக்கப்பட்டது' }, body: { en: 'Mylapore Branch · brightness dropped 92%', ta: 'மயிலாப்பூர் கிளை · ஒளிர்வு 92% குறைந்தது' }, link: '/health', alert_id: null, created_at: ago(68) },
        { id: 'n4', kind: 'recorder', title: { en: 'DVR hard disk error', ta: 'DVR ஹார்ட் டிஸ்க் பிழை' }, body: { en: 'Mylapore Branch · recording stopped on 2 channels', ta: 'மயிலாப்பூர் கிளை · 2 சேனல்களில் பதிவு நின்றது' }, link: '/recorder', alert_id: null, created_at: ago(55) },
        { id: 'n5', kind: 'digest', title: { en: 'Your daily summary is ready', ta: 'உங்கள் தினசரி சுருக்கம் தயார்' }, body: { en: '29 alerts · median response 83 s', ta: '29 எச்சரிக்கைகள் · சராசரி பதில் 83 வி' }, link: '/reports', alert_id: null, created_at: ago(60 * 9) },
        { id: 'n6', kind: 'checklist', title: { en: 'Closing checklist: 1 item failed', ta: 'மூடும் சரிபார்ப்பு: 1 உருப்படி தோல்வி' }, body: { en: 'Showroom lights left on at 21:44', ta: 'இரவு 9:44-க்கு ஷோரூம் விளக்குகள் எரிந்தன' }, link: '/checklist', alert_id: null, created_at: ago(60 * 14) },
      ];
      return json(200, { items: (empty ? [] : rows).map((r) => ({ ...r, read_at: mockState.inboxRead.has(r.id) || r.id === 'n5' ? ago(1) : null })).filter((r) => q('unread') !== 'true' || !r.read_at) });
    }
    if (method === 'POST' && (m = /^\/me\/notifications\/([^/]+)\/read$/.exec(path))) {
      mockState.inboxRead.add(id1());
      return json(200, { id: id1() });
    }
    if (method === 'GET' && path === '/me/sessions') {
      const rows = [
        { id: 's1', current: true, device: 'This phone', user_agent: 'WatchMAN mobile 1.0', city: 'Chennai', ip_masked: '49.204.x.x', aal: 'aal2', created_at: ago(60 * 24 * 3), last_seen_at: ago(0) },
        { id: 's2', current: false, device: 'Chrome on Windows', user_agent: 'Chrome 141', city: 'Chennai', ip_masked: '106.51.x.x', aal: 'aal2', created_at: ago(60 * 24 * 8), last_seen_at: ago(60 * 2) },
        { id: 's3', current: false, device: 'iPad (Safari)', user_agent: 'Safari 19', city: 'Coimbatore', ip_masked: '157.46.x.x', aal: 'aal1', created_at: ago(60 * 24 * 20), last_seen_at: ago(60 * 24 * 4) },
      ];
      return json(200, { items: rows.filter((r) => !mockState.sessionsRevoked.has(r.id)) });
    }
    if (method === 'DELETE' && (m = /^\/me\/sessions\/([^/]+)$/.exec(path))) {
      mockState.sessionsRevoked.add(id1());
      return json(204, undefined);
    }

    /* ---------------- staff face enrolment (P10) ---------------- */
    if (method === 'GET' && path === '/staff') {
      if (!can('staff:read')) return problem(403, 'Forbidden');
      const qq = (q('q') ?? '').toLowerCase();
      return json(200, { items: STAFF[tenant].filter((st) => !qq || st.full_name.toLowerCase().includes(qq)).map((st) => ({ ...st, tenant_id: T.id, active: true })) });
    }
    if ((m = /^\/staff\/([^/]+)\/face-templates$/.exec(path)) && method === 'POST') {
      if (!can('face_template:write')) return problem(403, 'Forbidden');
      const st = STAFF[tenant].find((x) => x.id === id1());
      if (!st) return problem(404, 'Not found');
      if (!st.face_consent) return problem(409, 'an active face_attendance consent is required before enrolment (P10)', 'face.no_consent');
      // Demo: a file named after a contract reason (e.g. "side-blurry.jpg") is rejected with it.
      const names = formNames(init.body, 'photos');
      if (names.length === 0) return problem(422, 'photos are required');
      const reasonOf = (n: string) => FACE_REJECTION_REASONS.find((r) => n.toLowerCase().includes(r));
      const pre: { index: number; reason: string }[] = [];
      const worker: { index: number; reason: string }[] = [];
      names.forEach((n, index) => {
        const r = reasonOf(n);
        if (r === 'too_large' || r === 'unsupported_type') pre.push({ index, reason: r });
        else if (r) worker.push({ index, reason: r });
      });
      const jobId = `0193f000-0000-7000-8000-${String(mockState.faceJobs.size + 1).padStart(12, '0')}`;
      mockState.faceJobs.set(jobId, { staff_id: st.id, accepted: names.length - pre.length, pre, worker, created: Date.now() });
      return json(202, { staff_id: st.id, job_id: jobId, status: names.length - pre.length > 0 ? 'queued' : 'failed', accepted: names.length - pre.length, rejected: pre });
    }
    if (method === 'GET' && (m = /^\/staff\/([^/]+)\/face-templates\/jobs\/([^/]+)$/.exec(path))) {
      if (!can('staff:read')) return problem(403, 'Forbidden');
      const job = mockState.faceJobs.get(m[2]!);
      if (!job || job.staff_id !== id1()) return problem(404, 'Not found');
      const elapsed = Date.now() - job.created;
      const doneJob = elapsed >= FACE_JOB_MS;
      const templates = doneJob ? job.accepted - job.worker.length : 0;
      const status = !doneJob ? (elapsed < FACE_JOB_MS / 3 ? 'queued' : 'processing') : templates > 0 ? 'enrolled' : 'failed';
      return json(200, {
        staff_id: job.staff_id, job_id: m[2], status, accepted: job.accepted, templates, rejected: doneJob ? [...job.pre, ...job.worker].sort((a, b) => a.index - b.index) : job.pre,
        error: status === 'failed' ? 'no_usable_face' : null, created_at: new Date(job.created).toISOString(), finished_at: doneJob ? new Date(job.created + FACE_JOB_MS).toISOString() : null,
      });
    }

    /* ---------------- technician ---------------- */
    if (method === 'GET' && path === '/technician/jobs') {
      if (role !== 'technician') return problem(403, 'Forbidden');
      return json(200, { items: empty ? [] : seedJobs().map((j) => ({ ...j, ...((mockState.jobs.get(j.job_id) as object) ?? {}) })) });
    }
    if ((m = /^\/technician\/jobs\/([^/]+)$/.exec(path))) {
      const j = seedJobs().find((x) => x.job_id === id1());
      if (!j) return problem(404, 'Not found');
      if (method !== 'GET') return problem(405, 'Method not allowed');
      return json(200, { ...j, ...((mockState.jobs.get(j.job_id) as object) ?? {}) });
    }
    // Jobs are site surveys: completion reads the survey and PATCHes it (status submitted + checklist meta).
    if ((m = /^\/site-surveys\/([^/]+)$/.exec(path))) {
      const j = seedJobs().find((x) => x.job_id === id1());
      if (!j) return problem(404, 'Not found');
      const saved = (mockState.jobs.get(j.job_id) as { status?: string; checklist?: Record<string, unknown>; updated_at?: string } | undefined) ?? {};
      const row = { id: j.job_id, site_id: j.site_id, tenant_id: j.vertical === 'logistics' ? TENANTS.kaveri.id : TENANTS.lakshmi.id, status: saved.status === 'submitted' ? 'submitted' : 'draft', checklist: saved.checklist ?? { kind: j.kind }, updated_at: saved.updated_at ?? ago(60) };
      if (method === 'PATCH') {
        const allowed = new Set(['checklist', 'jitter_ms', 'notes', 'photo_keys', 'status', 'upload_mbps']);
        if (!Object.keys(body).length || Object.keys(body).some((k) => !allowed.has(k))) return problem(422, 'Validation failed');
        const next = { status: body.status === 'submitted' ? 'submitted' : saved.status, checklist: (body.checklist as Record<string, unknown> | undefined) ?? row.checklist, updated_at: new Date().toISOString() };
        mockState.jobs.set(j.job_id, next);
        return remember({ ...row, status: body.status ?? row.status, checklist: next.checklist, updated_at: next.updated_at });
      }
      if (method !== 'GET') return problem(405, 'Method not allowed');
      return json(200, row);
    }
    if (method === 'GET' && path === '/inventory') return json(200, { items: PARTS });
    if (method === 'POST' && path === '/placement-scores') {
      const cam = camById(String(body.camera_id));
      const pack = String(body.pack ?? 'jewellery.counter');
      const fail = cam?.kind === 'anpr' || cam?.status === 'degraded';
      const warn = cam?.kind === 'entrance';
      return json(200, {
        camera_id: String(body.camera_id), camera_name: cam?.name ?? 'Camera', pack, result: body.override_reason ? 'warn' : fail ? 'fail' : warn ? 'warn' : 'pass',
        reasons: fail
          ? [{ en: 'Plate is 64 px wide; ANPR needs at least 130 px. Lower the camera to 2.4 m or zoom to 6 mm.', ta: 'நம்பர் பிளேட் 64 px அகலம்; ANPR-க்கு குறைந்தது 130 px தேவை. கேமராவை 2.4 மீ உயரத்திற்கு இறக்கவும் அல்லது 6 மிமீ ஜூம் செய்யவும்.' }, { en: 'Strong backlight from the gate after 16:00.', ta: 'மாலை 4 மணிக்குப் பின் வாயிலிலிருந்து வலுவான பின்னொளி.' }]
          : warn
            ? [{ en: 'Faces are 52 px at the door line; 80 px recommended for the helmet/mask rule.', ta: 'கதவுக் கோட்டில் முகங்கள் 52 px; ஹெல்மெட்/முகமூடி விதிக்கு 80 px பரிந்துரைக்கப்படுகிறது.' }]
            : [{ en: 'Counter fully visible, trays 48 px, no glare on glass.', ta: 'கவுண்டர் முழுமையாகத் தெரிகிறது, தட்டுகள் 48 px, கண்ணாடியில் கண்கூச்சம் இல்லை.' }],
        metrics: { face_px: warn ? 52 : 96, plate_px: fail ? 64 : null, glare: fail ? 0.4 : 0.05, coverage: 0.96 }, override: !!body.override_reason, scored_at: new Date().toISOString(), scored_by: me.display_name,
      });
    }
    if (method === 'POST' && path === '/recorders/test') {
      const creds = body.credentials as { password?: string } | undefined;
      if (creds?.password === 'wrong') return json(200, { ok: false, error_code: 'auth_failed', message: 'Authentication failed' });
      return json(200, { ok: true, latency_ms: 42, channels_detected: Number(body.channel) > 0 ? 8 : 0, substream_ok: true, resolution: '704x576', codec: 'H.264' });
    }
    if (method === 'POST' && path === '/site-surveys/photos') return remember({ storage_key: `surveys/${idem ?? 'photo'}.jpg` });
    if (method === 'POST' && path === '/recorders') {
      if (!body.site_id || !body.host || !body.vendor) return problem(422, 'Validation failed');
      return remember({ id: `rec-${mockState.surveys.size + 1}`, has_credentials: !!body.credentials });
    }
    if (method === 'POST' && path === '/site-surveys') {
      const allowed = new Set(['checklist', 'jitter_ms', 'notes', 'photo_keys', 'site_id', 'status', 'tenant_id', 'upload_mbps']);
      if (Object.keys(body).some((k) => !allowed.has(k)) || !body.site_id) return problem(422, 'Validation failed');
      const key = String((body.checklist as { client_submission_id?: string } | undefined)?.client_submission_id ?? idem);
      mockState.surveys.set(key, body);
      return remember({ id: `survey-${key.slice(0, 8)}`, status: 'submitted', site_id: body.site_id });
    }
    if (method === 'POST' && path === '/technician/speed-test') {
      const len = typeof body.payload === 'string' ? body.payload.length : 0;
      return json(200, { received_bytes: len, server_duration_ms: 5 });
    }
    if (method === 'GET' && (m = /^\/technician\/jobs\/([^/]+)\/connector$/.exec(path))) {
      return json(200, { job_id: id1(), enrollment_code: 'WM-7Q4K-92XD', enrollment_expires_at: ahead(120), endpoint_host: 'wg.watchman.test', device_model_hint: 'GL.iNet GL-MT300N-V2', status: 'pending' });
    }
    return problem(404, `No mock for ${method} ${path}`);
  };
}
