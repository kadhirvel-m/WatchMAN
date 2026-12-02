/**
 * In-process fake of gateway /api/v1 used in mock mode. It goes through the real
 * ApiClient (headers, validation, error mapping) so mock mode exercises the same
 * code paths as production.
 */
import type { FetchLike } from '../client';
import { ROLES, type Alert, type Role } from '../types';
import { MEDIA, dailySummary, mockMe, seedAlerts, seedCameras, seedJobs, siteHealth } from './fixtures';

type MockEmergency = {
  id: string;
  action: string;
  scope: string;
  site_id: string | null;
  until: string;
  at: string;
  status: string;
  ended: boolean;
  callees?: { name: string; role: string; phone_last4?: string; channel: string; status: string }[];
  clips_requested?: number;
  polls?: number;
};

type MockState = {
  alerts: Alert[];
  emergencies: Map<string, MockEmergency>;
  idempotency: Map<string, unknown>;
  surveys: Map<string, unknown>;
  prefs: unknown;
};

export const mockState: MockState = {
  alerts: seedAlerts(),
  emergencies: new Map(),
  idempotency: new Map(),
  surveys: new Map(),
  prefs: { push_enabled: true, min_push_severity: 'medium', quiet_hours: { enabled: false, start: '22:00', end: '07:00', timezone: 'Asia/Kolkata' }, locale: 'en' },
};

export function resetMockState(): void {
  mockState.alerts = seedAlerts();
  mockState.emergencies.clear();
  mockState.idempotency.clear();
  mockState.surveys.clear();
}

/** Mock access tokens look like `mock.<role>`. */
export const mockTokenForRole = (role: Role) => `mock.${role}`;
function roleFromAuth(header: string | null): Role | null {
  const m = /^Bearer mock\.([a-z_]+)$/.exec(header ?? '');
  const r = m?.[1];
  return r && (ROLES as readonly string[]).includes(r) ? (r as Role) : null;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json', ...headers },
  });
const problem = (status: number, title: string) => json(status, { type: 'about:blank', title, status });

export type MockFetchOptions = { latencyMs?: number };

export function createMockFetch(opts: MockFetchOptions = {}): FetchLike {
  return async (input, init) => {
    if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
    const url = new URL(input);
    const method = (init.method ?? 'GET').toUpperCase();
    const headers = new Headers(init.headers as HeadersInit);
    const role = roleFromAuth(headers.get('Authorization'));
    if (!role) return problem(401, 'Unauthorized');
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const idem = headers.get('Idempotency-Key');
    const me = mockMe(role);
    const can = (p: string) => me.permissions.includes(p);

    const remember = (res: unknown) => {
      if (idem) mockState.idempotency.set(`${method} ${path} ${idem}`, res);
      return json(200, res);
    };
    if (idem && mockState.idempotency.has(`${method} ${path} ${idem}`)) {
      return json(200, mockState.idempotency.get(`${method} ${path} ${idem}`));
    }

    let m: RegExpExecArray | null;
    // Gateway returns DB-row shaped alerts (`id`, `acknowledged_at`); the client normalises them.
    const toRow = (a: Alert) => {
      const { alert_id, acked_at, ...rest } = a;
      return { ...rest, id: alert_id, acknowledged_at: acked_at ?? null };
    };
    if (method === 'GET' && path === '/me') {
      const { user_id, ...rest } = me;
      return json(200, { ...rest, id: user_id });
    }
    if (headers.get('X-WM-Tenant-Id') && me.tenant_id && headers.get('X-WM-Tenant-Id') !== me.tenant_id) return problem(403, 'Tenant not permitted');

    if (method === 'GET' && path === '/alerts') {
      if (!can('alerts:read')) return problem(403, 'Forbidden');
      const status = url.searchParams.get('status');
      const items = mockState.alerts
        .filter((a) => (status === 'open' ? a.status === 'open' : true))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return json(200, { items: items.map(toRow) });
    }
    if (method === 'GET' && (m = /^\/alerts\/([^/]+)\/snapshot-url$/.exec(path))) {
      const a = mockState.alerts.find((x) => x.alert_id === decodeURIComponent(m![1]!));
      if (!a?.snapshot_key) return problem(404, 'Not Found');
      return json(200, { url: `${MEDIA}/snapshots/${a.alert_id}.jpg?sig=mock`, expires_at: new Date(Date.now() + 300_000).toISOString() });
    }
    if (method === 'GET' && (m = /^\/alerts\/([^/]+)$/.exec(path))) {
      const a = mockState.alerts.find((x) => x.alert_id === decodeURIComponent(m![1]!));
      return a ? json(200, toRow(a)) : problem(404, 'Not found');
    }
    if (method === 'POST' && (m = /^\/alerts\/([^/]+)\/(ack|false-alarm|real-incident|escalate)$/.exec(path))) {
      if (!can('alerts:ack')) return problem(403, 'Forbidden');
      const a = mockState.alerts.find((x) => x.alert_id === decodeURIComponent(m![1]!));
      if (!a) return problem(404, 'Not found');
      const map = { ack: 'acknowledged', 'false-alarm': 'false_alarm', 'real-incident': 'real_incident', escalate: 'escalated' } as const;
      a.status = map[m[2] as keyof typeof map];
      a.acked_at = new Date().toISOString();
      a.acked_by_name = me.display_name;
      return remember(toRow(a));
    }
    if (method === 'GET' && (m = /^\/clips\/([^/]+)\/url$/.exec(path))) {
      return json(200, { url: `${MEDIA}/clips/${m[1]}.mp4?sig=mock`, expires_at: new Date(Date.now() + 300_000).toISOString() });
    }

    if (method === 'GET' && path === '/cameras') {
      const site = url.searchParams.get('site_id');
      return json(200, {
        items: seedCameras()
          .filter((c) => !site || c.site_id === site)
          .map(({ camera_id, reason, analysed, ...c }) => ({ ...c, id: camera_id, status_reason: reason ?? null, analysis_enabled: analysed })),
      });
    }
    if (method === 'GET' && (m = /^\/cameras\/([^/]+)\/snapshot$/.exec(path))) {
      const now = new Date().toISOString();
      return json(200, { url: `${MEDIA}/snapshots/${m[1]}.jpg?t=${Date.now()}`, captured_at: now });
    }
    if (method === 'GET' && (m = /^\/sites\/([^/]+)\/health$/.exec(path))) return json(200, siteHealth(decodeURIComponent(m[1]!)));
    if (method === 'GET' && path === '/reports/summary') return json(200, dailySummary(url.searchParams.get('site_id')));

    if (method === 'GET' && path === '/emergency') {
      for (const p of mockState.emergencies.values()) {
        if (p.action !== 'panic' || p.ended || !p.callees) continue;
        p.polls = (p.polls ?? 0) + 1;
        if (p.polls >= 2 && p.callees[0]) p.callees[0].status = 'answered';
        if (p.polls >= 3 && p.callees[1]) p.callees[1].status = 'calling';
        if (p.polls >= 3) p.status = 'acknowledged';
      }
      const includeEnded = url.searchParams.get('include_ended') === 'true';
      const rows = [...mockState.emergencies.values()].filter((e) => includeEnded || !e.ended);
      return json(200, { items: rows.map(({ ended: _e, ...r }) => r) });
    }
    if (method === 'POST' && path === '/emergency') {
      const action = String(body.action);
      const perm = action === 'panic' ? 'emergency:panic' : action === 'mute' ? 'emergency:mute' : action === 'pause_analysis' ? 'emergency:pause' : 'emergency:lockdown';
      if (!can(perm)) return problem(403, 'Forbidden');
      if (typeof body.reason !== 'string' || body.reason.length < 3) return problem(422, 'Validation failed');
      const id = `em-${mockState.emergencies.size + 1}`;
      const until = new Date(Date.now() + Number(body.duration_minutes ?? 60) * 60_000).toISOString();
      const row: MockEmergency = {
        id,
        action,
        scope: String(body.scope),
        site_id: (body.site_id as string | undefined) ?? null,
        until,
        at: new Date().toISOString(),
        status: action === 'panic' ? 'calling' : 'active',
        ended: false,
        ...(action === 'panic'
          ? {
              callees: [
                { name: 'Owner (Lakshmi)', role: 'tenant_owner', phone_last4: '4321', channel: 'voice', status: 'calling' },
                { name: 'Manager (Ravi)', role: 'site_manager', phone_last4: '9876', channel: 'voice', status: 'queued' },
                { name: 'WatchMAN support desk', role: 'support', channel: 'voice', status: 'queued' },
              ],
              clips_requested: 5,
              polls: 0,
            }
          : {}),
      };
      mockState.emergencies.set(id, row);
      const { ended: _e, polls: _p, ...out } = row;
      if (idem) mockState.idempotency.set(`${method} ${path} ${idem}`, out);
      return json(201, out);
    }
    if (method === 'DELETE' && (m = /^\/emergency\/([^/]+)$/.exec(path))) {
      const row = mockState.emergencies.get(decodeURIComponent(m[1]!));
      if (!row) return problem(404, 'Not found');
      row.ended = true;
      row.status = row.action === 'panic' ? 'cancelled' : 'ended';
      return json(200, { id: row.id, status: row.status });
    }
    if (method === 'POST' && path === '/assistant/query') {
      const isVoice = typeof init.body !== 'string';
      const locale = !isVoice && (body.locale as string) === 'ta' ? 'ta' : 'en';
      const text = isVoice ? '(voice note)' : String(body.text ?? '');
      const ta = locale === 'ta';
      return json(200, {
        conversation_id: 'conv-1',
        locale,
        answer: ta
          ? `இன்று 2 எச்சரிக்கைகள் உள்ளன. மிக சமீபத்தியது: கவுண்டர் 2 – திறந்த தட்டுடன் வாடிக்கையாளர் தனியாக (alert 0193a001…0001, 3 நிமிடங்களுக்கு முன்).`
          : `You asked: "${text.slice(0, 80)}". Today there are 2 open alerts. Latest: Counter 2 – customer alone with open tray (alert 0193a001…0001, 3 min ago).`,
        parts: [
          { type: 'image', url: `${MEDIA}/snapshots/a1.jpg`, caption: 'Counter 2 overhead' },
          { type: 'video', url: `${MEDIA}/clips/a1.mp4`, caption: '15 s clip' },
        ],
      });
    }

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

    if (method === 'GET' && path === '/technician/jobs') {
      if (role !== 'technician') return problem(403, 'Forbidden');
      return json(200, { items: seedJobs() });
    }
    if (method === 'GET' && (m = /^\/technician\/jobs\/([^/]+)$/.exec(path))) {
      const j = seedJobs().find((x) => x.job_id === decodeURIComponent(m![1]!));
      return j ? json(200, j) : problem(404, 'Not found');
    }
    if (method === 'POST' && path === '/recorders/test') {
      const creds = body.credentials as { password?: string } | undefined;
      if (creds?.password === 'wrong') return json(200, { ok: false, error_code: 'auth_failed', message: 'Authentication failed' });
      return json(200, { ok: true, latency_ms: 42, channels_detected: Number(body.channel) > 0 ? 8 : 0, substream_ok: true, resolution: '704x576', codec: 'H.264' });
    }
    if (method === 'POST' && path === '/site-surveys/photos') {
      return remember({ storage_key: `surveys/${idem ?? 'photo'}.jpg` });
    }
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
      return json(200, {
        job_id: decodeURIComponent(m[1]!),
        enrollment_code: 'WM-7Q4K-92XD',
        enrollment_expires_at: new Date(Date.now() + 2 * 3600_000).toISOString(),
        endpoint_host: 'wg.watchman.test',
        device_model_hint: 'GL.iNet GL-MT300N-V2',
        status: 'pending',
      });
    }
    return problem(404, `No mock for ${method} ${path}`);
  };
}
