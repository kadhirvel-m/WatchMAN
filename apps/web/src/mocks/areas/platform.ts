/**
 * Mocks of the UI v2 contract additions shared by several areas (docs/ui-rebuild/SCREENS.md, "Contract
 * additions"): live video sessions, recorded playback, rule test-on-clip, analytics aggregates, sessions,
 * profile, platform status, face enrolment, plan change, payment links, integration tests, DLQ, stream
 * fleet, WhatsApp template health, model registry and inventory. The gateway answers these with 501 until
 * the backend implements them; the mock implements realistic behaviour from the fixture DB so screens can
 * be built now. Owned by the orchestrator: area builders extend behaviour in their own area file with
 * `{ override: true }` rather than editing this one.
 */
import type * as T from '@/lib/api/types';
import type { ResponseOf } from '@/lib/api/types';
import { asArray, asNumber, asRecord, asString } from '@/lib/api/json';
import type { MockDb } from '../fixtures';
import { audit, findScoped, invalid, isUuid, mockRoute, notFound, nowIso, problem, scope, snapshotSvg, type Ctx, type RouteDef } from '../kit';
import { areaStore } from './store';
import { FACE_REJECTION_REASONS } from '@/features/org-staff/face-reasons';

const IST_MS = 330 * 60_000;
// Face enrolment jobs (POST /staff/{id}/face-templates → GET …/jobs/{job_id}); the "worker" finishes after FACE_JOB_MS.
type FaceRejection = ResponseOf<'/staff/{id}/face-templates/jobs/{job_id}', 'get'>['rejected'][number];
const FACE_REASONS = FACE_REJECTION_REASONS;
const FACE_JOB_MS = 3000;
const faceJobs = new Map<string, { staff_id: string; job_id: string; accepted: number; worker: FaceRejection[]; pre: FaceRejection[]; created: number }>();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SEVERITIES: T.Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

type Bucket = 'hour' | 'day' | 'week';
type RuleTest = ResponseOf<'/rules/test/{job_id}', 'get'> & { tenant_id: string; created_ms: number };
type Model = ResponseOf<'/admin/models/{id}/rollout', 'post'>;

/** Mutable state of the platform mocks (live sessions, rule-test jobs, models, sessions). */
export function platformStore(db: MockDb) {
  return areaStore(db, 'platform', () => ({
    liveSessions: [] as { id: string; camera_id: string; tenant_id: string; user_id: string; expires_at: string }[],
    ruleTests: [] as RuleTest[],
    revokedSessions: [] as string[],
    models: [] as Model[],
    profile: {} as Record<string, { display_name?: string; locale?: T.Locale; timezone?: string; whatsapp_opted_out?: boolean }>,
  }));
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------
function range(query: URLSearchParams, defDays: number, maxDays = 93): { from: number; to: number } | Response {
  const to = query.get('to') ? Date.parse(query.get('to')!) : Date.now();
  const from = query.get('from') ? Date.parse(query.get('from')!) : to - defDays * DAY;
  if (Number.isNaN(from) || Number.isNaN(to)) return invalid('from / to must be RFC 3339 timestamps');
  if (from >= to) return invalid('from must be before to');
  if (to - from > maxDays * DAY) return invalid(`the range may span at most ${maxDays} days`);
  return { from, to };
}
const bucketOf = (query: URLSearchParams, from: number, to: number): Bucket => {
  const b = query.get('bucket');
  if (b === 'hour' || b === 'day' || b === 'week') return b;
  return to - from <= 2 * DAY ? 'hour' : to - from <= 45 * DAY ? 'day' : 'week';
};
const bucketMs = (b: Bucket) => (b === 'hour' ? HOUR : b === 'day' ? DAY : 7 * DAY);
/** Bucket start aligned to IST clock hours / days / ISO weeks (Monday). */
function alignStart(t: number, b: Bucket): number {
  const local = t + IST_MS;
  if (b === 'hour') return Math.floor(local / HOUR) * HOUR - IST_MS;
  const day = Math.floor(local / DAY) * DAY;
  if (b === 'day') return day - IST_MS;
  const weekday = (new Date(day).getUTCDay() + 6) % 7;
  return day - weekday * DAY - IST_MS;
}
function bucketStarts(from: number, to: number, b: Bucket): number[] {
  const out: number[] = [];
  for (let s = alignStart(from, b); s < to && out.length < 2000; s += bucketMs(b)) out.push(s);
  return out;
}
const iso = (ms: number) => new Date(ms).toISOString();
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};
const pct = (xs: number[], p: number) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};
const ackSeconds = (a: T.Alert) => (a.acknowledged_at && a.created_at ? Math.max(0, Math.round((Date.parse(a.acknowledged_at) - Date.parse(a.created_at)) / 1000)) : null);
/** Deterministic pseudo-random in [0,1) from a string + number. */
function noise(key: string, n: number): number {
  let h = 2166136261 ^ n;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10_000) / 10_000;
}
const tenantOf = (ctx: Ctx) => ctx.tenantId ?? '';

function alertsIn(db: MockDb, ctx: Ctx, query: URLSearchParams, from: number, to: number): T.Alert[] {
  const site = query.get('site_id');
  const cam = query.get('camera_id');
  const sev = query.get('severity');
  return scope(db.alerts, ctx).filter((a) => {
    const at = Date.parse(a.created_at ?? '');
    return at >= from && at < to && (!site || a.site_id === site) && (!cam || a.camera_id === cam) && (!sev || a.severity === sev);
  });
}

function cameraForLive(db: MockDb, ctx: Ctx, id: string): T.Camera | Response {
  const cam = findScoped(db.cameras, ctx, id);
  return cam ?? notFound();
}

const gap = (start: number, end: number, reason: 'offline' | 'no_recording' | 'retention' | 'unknown') => ({ start: iso(start), end: iso(end), reason });

/** Recorded segments of a camera: continuous except an outage window derived from the camera id (and live outages). */
function recordingsOf(db: MockDb, cam: T.Camera, from: number, to: number, retentionDays: number) {
  const earliest = Date.now() - retentionDays * DAY;
  const start = Math.max(from, earliest);
  const gaps: ReturnType<typeof gap>[] = [];
  if (from < earliest) gaps.push(gap(from, Math.min(earliest, to), 'retention'));
  // A deterministic ~40 min nightly outage per camera, plus "offline since last frame" for offline cameras.
  for (let d = alignStart(start, 'day'); d < to; d += DAY) {
    const s = d + (2 + Math.floor(noise(cam.id ?? '', d / DAY) * 3)) * HOUR;
    const e = s + 40 * 60_000;
    if (e > start && s < to) gaps.push(gap(Math.max(s, start), Math.min(e, to), 'no_recording'));
  }
  if ((cam.status === 'offline' || cam.status === 'unreachable') && cam.last_frame_at) {
    const s = Math.max(Date.parse(cam.last_frame_at), start);
    if (s < to) gaps.push(gap(s, to, 'offline'));
  }
  gaps.sort((a, b) => a.start.localeCompare(b.start));
  const segments: { start: string; end: string; quality: 'main' | 'sub' }[] = [];
  let cursor = start;
  for (const g of gaps) {
    const gs = Date.parse(g.start);
    if (gs > cursor) segments.push({ start: iso(cursor), end: iso(gs), quality: 'main' });
    cursor = Math.max(cursor, Date.parse(g.end));
  }
  if (cursor < to) segments.push({ start: iso(cursor), end: iso(to), quality: 'main' });
  const events = db.alerts
    .filter((a) => a.camera_id === cam.id && Date.parse(a.created_at ?? '') >= from && Date.parse(a.created_at ?? '') < to)
    .slice(0, 500)
    .map((a) => ({ id: a.event_id ?? a.id ?? '', at: a.created_at ?? nowIso(), severity: (a.severity ?? 'info') as T.Severity, rule_id: a.rule_id ?? '', alert_id: a.id ?? null }));
  return { segments, gaps, events, earliest };
}

function retentionDaysFor(db: MockDb, tenantId: string | null | undefined): number {
  return db.subscriptions.find((s) => s.tenant_id === tenantId && s.status !== 'cancelled')?.retention_days ?? 30;
}

function seedModels(): Model[] {
  const at = (days: number) => iso(Date.now() - days * DAY);
  return [
    { id: 'person-detector@2026.11.3', task: 'detect.person', name: 'Person detector', version: '2026.11.3', stage: 'ga', canary_percent: 100, tenant_ids: [], pinned: false, created_at: at(40), promoted_at: at(30), metrics: { precision: 0.962, recall: 0.941, false_alarm_rate: 0.021, eval_set: 'tn-retail-2026q4' } },
    { id: 'person-detector@2026.12.1', task: 'detect.person', name: 'Person detector', version: '2026.12.1', stage: 'canary', canary_percent: 10, tenant_ids: [], pinned: false, created_at: at(6), promoted_at: at(2), metrics: { precision: 0.971, recall: 0.948, false_alarm_rate: 0.017, eval_set: 'tn-retail-2026q4' } },
    { id: 'tray-classifier@1.4.0', task: 'jewellery.tray', name: 'Tray-out classifier', version: '1.4.0', stage: 'ga', canary_percent: 100, tenant_ids: [], pinned: true, created_at: at(90), promoted_at: at(80), metrics: { precision: 0.93, recall: 0.9, false_alarm_rate: 0.04, eval_set: 'jewellery-counters-v3' } },
    { id: 'anpr-in@3.2.0', task: 'logistics.anpr', name: 'ANPR (Indian plates)', version: '3.2.0', stage: 'shadow', canary_percent: 0, tenant_ids: [], pinned: false, created_at: at(3), promoted_at: null, metrics: { precision: 0.955, recall: null, false_alarm_rate: null, eval_set: 'tn-gates-2026' } },
  ];
}

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------
export const handlers: RouteDef[] = [
  // ---- live video -----------------------------------------------------------
  mockRoute('post', '/cameras/{id}/live-sessions', 'camera:live_view', async ({ ctx, db, params, body, reply }) => {
    const cam = cameraForLive(db, ctx, params.id!);
    if (cam instanceof Response) return cam;
    const b = await body();
    const store = platformStore(db);
    const now = Date.now();
    store.liveSessions = store.liveSessions.filter((s) => Date.parse(s.expires_at) > now);
    const viewers = store.liveSessions.filter((s) => s.camera_id === cam.id).length;
    const maxSeconds = Math.min(Math.max(asNumber(b.max_seconds) ?? 600, 30), 1800);
    const offline = cam.status === 'offline' || cam.status === 'unreachable' || cam.status === 'auth_failed';
    const busy = viewers >= 4; // V03: DVRs allow few concurrent connections per channel
    const wanted = asString(b.mode) || 'auto';
    const mode = offline || busy ? 'snapshot' : wanted === 'auto' ? 'webrtc' : (wanted as 'webrtc' | 'hls' | 'mjpeg');
    const id = crypto.randomUUID();
    const expires = iso(now + 120_000);
    store.liveSessions.push({ id, camera_id: cam.id ?? '', tenant_id: cam.tenant_id ?? '', user_id: ctx.user.id, expires_at: expires });
    audit(db, ctx, 'camera.live_view', 'cameras', cam.id ?? null, { session_id: id, mode });
    const quality = b.quality === 'main' ? 'main' : 'sub';
    return reply({
      session_id: id, camera_id: cam.id ?? '', mode, quality,
      url: mode === 'snapshot' ? '' : `https://live.mock.watchman.in/v1/${mode === 'hls' ? `hls/${id}/index.m3u8` : mode === 'mjpeg' ? `mjpeg/${id}` : `whep/${id}`}?token=mock`,
      ice_servers: mode === 'webrtc' ? [{ urls: ['stun:stun.watchman.in:3478'] }, { urls: ['turn:turn.watchman.in:3478?transport=udp'], username: 'mock', credential: 'mock' }] : [],
      expires_at: expires, ttl_seconds: 120, max_seconds: maxSeconds, started_at: iso(now), viewers: viewers + 1,
      fallback: { snapshot_url: offline ? null : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(snapshotSvg(cam))}`, refresh_seconds: 2, reason: offline ? 'camera_offline' : busy ? 'max_viewers' : null },
    }, 201);
  }),
  mockRoute('delete', '/cameras/{id}/live-sessions/{session_id}', 'camera:live_view', ({ ctx, db, params, reply }) => {
    const cam = cameraForLive(db, ctx, params.id!);
    if (cam instanceof Response) return cam;
    const store = platformStore(db);
    const s = store.liveSessions.find((x) => x.id === params.session_id && x.camera_id === cam.id);
    if (!s) return notFound();
    store.liveSessions = store.liveSessions.filter((x) => x !== s);
    return reply(undefined, 204);
  }),

  // ---- recorded playback -----------------------------------------------------
  mockRoute('get', '/cameras/{id}/recordings', 'clip:read', ({ ctx, db, params, query, reply }) => {
    const cam = cameraForLive(db, ctx, params.id!);
    if (cam instanceof Response) return cam;
    const r = range(query, 1, 7);
    if (r instanceof Response) return r;
    const days = retentionDaysFor(db, cam.tenant_id);
    const rec = recordingsOf(db, cam, r.from, r.to, days);
    return reply({ camera_id: cam.id ?? '', from: iso(r.from), to: iso(r.to), retention_days: days, earliest_available_at: iso(rec.earliest), segments: rec.segments, gaps: rec.gaps, events: rec.events });
  }),
  mockRoute('post', '/cameras/{id}/playback', 'clip:read', async ({ ctx, db, params, body, reply }) => {
    const cam = cameraForLive(db, ctx, params.id!);
    if (cam instanceof Response) return cam;
    const b = await body();
    const from = Date.parse(asString(b.from));
    const to = Date.parse(asString(b.to));
    if (Number.isNaN(from) || Number.isNaN(to) || from >= to) return invalid('from and to are required and from must be before to');
    if (to - from > 2 * HOUR) return invalid('a playback range may span at most 2 hours');
    if (to > Date.now() + 60_000) return invalid('the range ends in the future; use a live session');
    const days = retentionDaysFor(db, cam.tenant_id);
    const rec = recordingsOf(db, cam, from, to, days);
    const covered = rec.segments.reduce((s, x) => s + (Date.parse(x.end) - Date.parse(x.start)), 0);
    if (covered === 0) return problem(404, 'not_found', 'No recording is available for this range (V10)', 'playback.no_recording');
    const id = crypto.randomUUID();
    const format = b.format === 'mp4' ? 'mp4' : 'hls';
    audit(db, ctx, 'clip.playback', 'cameras', cam.id ?? null, { from: iso(from), to: iso(to) });
    return reply({ playback_id: id, camera_id: cam.id ?? '', from: iso(from), to: iso(to), format, url: `https://playback.mock.watchman.in/v1/${id}.${format === 'hls' ? 'm3u8' : 'mp4'}?token=mock`, expires_at: iso(Date.now() + 300_000), ttl_seconds: 300, coverage_ratio: Math.round((covered / (to - from)) * 1000) / 1000, gaps: rec.gaps.filter((g) => Date.parse(g.end) > from && Date.parse(g.start) < to) }, 201);
  }),

  // ---- rule test-on-clip ----------------------------------------------------------
  mockRoute('post', '/rules/test', 'rule:write', async ({ ctx, db, body, reply }) => {
    const b = await body();
    const def = db.ruleDefinitions.find((d) => d.id === b.rule_id);
    if (!def) return invalid('unknown rule_id');
    let source: RuleTest['source'];
    if (isUuid(b.clip_id)) {
      const clip = findScoped(db.clips, ctx, b.clip_id);
      if (!clip) return notFound();
      source = { clip_id: clip.id ?? null, camera_id: clip.camera_id ?? null, from: clip.from_ts ?? null, to: clip.to_ts ?? null, duration_s: clip.duration_s ?? 60 };
    } else if (isUuid(b.camera_id)) {
      const cam = findScoped(db.cameras, ctx, b.camera_id);
      if (!cam) return notFound();
      const from = Date.parse(asString(b.from));
      const to = Date.parse(asString(b.to));
      if (Number.isNaN(from) || Number.isNaN(to) || from >= to) return invalid('from and to are required with camera_id');
      if (to - from > 10 * 60_000) return invalid('a camera range test may span at most 10 minutes');
      source = { clip_id: null, camera_id: cam.id ?? null, from: iso(from), to: iso(to), duration_s: (to - from) / 1000 };
    } else return invalid('clip_id or camera_id + from + to is required');
    const thresholds = asRecord(b.thresholds);
    const duration = source.duration_s ?? 60;
    const limit = asNumber(thresholds.max_minutes) ?? asNumber(thresholds.min_duration_s) ?? asNumber(thresholds.max_seconds) ?? 30;
    const strict = asNumber(thresholds.min_confidence) ?? 0.7;
    const steps = Math.max(6, Math.min(40, Math.round(duration / 5)));
    const detections: RuleTest['detections'] = [];
    const timeline: RuleTest['timeline'] = [];
    const verdicts: RuleTest['verdicts'] = [];
    let fired = 0;
    let suppressed = 0;
    for (let i = 0; i < steps; i++) {
      const offset = Math.round((i * duration) / steps * 10) / 10;
      const score = Math.round((0.55 + noise(def.id ?? '', i) * 0.44) * 100) / 100;
      detections.push({ offset_s: offset, at: source.from ? iso(Date.parse(source.from) + offset * 1000) : null, track_id: `t${1 + (i % 3)}`, class: i % 4 === 3 ? 'tray' : 'person', score, bbox: [0.2 + (i % 5) * 0.08, 0.3, 0.18, 0.42], zone_ids: [] });
      const value = Math.round(offset * (limit > 60 ? 1 / 60 : 1) * 10) / 10;
      const would = score >= strict && value >= limit * 0.6 && i % 7 === 5;
      timeline.push({ offset_s: offset, value, threshold: limit, would_fire: would, reason: would ? 'threshold_exceeded' : score < strict ? 'below_confidence' : 'below_threshold' });
      if (would) {
        const cooldown = fired > 0;
        if (cooldown) suppressed++;
        else fired++;
        verdicts.push({ offset_s: offset, severity: (def.default_severity ?? 'medium') as T.Severity, outcome: cooldown ? 'suppressed_cooldown' : 'would_fire', title: { en: asString(asRecord(def.name).en) || (def.id ?? ''), ta: asString(asRecord(def.name).ta) } });
      }
    }
    const job: RuleTest = {
      job_id: crypto.randomUUID(), status: 'queued', rule_id: def.id ?? '', progress: 0, source, created_at: nowIso(), started_at: null, finished_at: null, error: null,
      detections, timeline, verdicts, summary: { would_fire: fired, suppressed, detections: detections.length }, tenant_id: tenantOf(ctx), created_ms: Date.now(),
    };
    platformStore(db).ruleTests.unshift(job);
    audit(db, ctx, 'rule.test', 'rule_definitions', null, { rule_id: def.id, job_id: job.job_id });
    return reply({ job_id: job.job_id, status: 'queued', rule_id: job.rule_id, created_at: job.created_at, estimated_seconds: 4 }, 202);
  }),
  mockRoute('get', '/rules/test/{job_id}', 'rule:read', ({ ctx, db, params, reply }) => {
    const job = platformStore(db).ruleTests.find((j) => j.job_id === params.job_id && (ctx.platform || j.tenant_id === ctx.tenantId));
    if (!job) return notFound();
    // Simulated progress: queued → running → succeeded over ~4 s.
    const age = Date.now() - job.created_ms;
    const progress = Math.min(1, age / 4000);
    const done = progress >= 1;
    const { tenant_id: _t, created_ms: _c, ...pub } = job;
    void _t;
    void _c;
    const n = Math.ceil(pub.detections.length * progress);
    return reply({
      ...pub,
      status: done ? 'succeeded' : age < 500 ? 'queued' : 'running',
      progress: Math.round(progress * 100) / 100,
      started_at: age >= 500 ? iso(job.created_ms + 500) : null,
      finished_at: done ? iso(job.created_ms + 4000) : null,
      detections: pub.detections.slice(0, n),
      timeline: pub.timeline.slice(0, n),
      verdicts: done ? pub.verdicts : [],
      summary: done ? pub.summary : { would_fire: 0, suppressed: 0, detections: n },
    });
  }),

  // ---- analytics ----------------------------------------------------------------------
  mockRoute('get', '/analytics/alerts/timeseries', 'alert:read', ({ ctx, db, query, reply }) => {
    const r = range(query, 1);
    if (r instanceof Response) return r;
    const bucket = bucketOf(query, r.from, r.to);
    const groupBy = (['severity', 'rule', 'site', 'camera'] as const).find((g) => g === query.get('group_by')) ?? 'severity';
    const alerts = alertsIn(db, ctx, query, r.from, r.to);
    const keyOf = (a: T.Alert) => (groupBy === 'severity' ? (a.severity ?? 'info') : groupBy === 'rule' ? (a.rule_id ?? '') : groupBy === 'site' ? (a.site_id ?? '') : (a.camera_id ?? 'none'));
    const labelOf = (k: string) => (groupBy === 'site' ? (db.sites.find((s) => s.id === k)?.name ?? null) : groupBy === 'camera' ? (db.cameras.find((c) => c.id === k)?.name ?? null) : groupBy === 'rule' ? (asString(asRecord(db.ruleDefinitions.find((d) => d.id === k)?.name).en) || null) : null);
    const keys = groupBy === 'severity' ? SEVERITIES.map(String) : [...new Set(alerts.map(keyOf))].sort();
    const starts = bucketStarts(r.from, r.to, bucket);
    const ms = bucketMs(bucket);
    const stats = (rows: T.Alert[]) => {
      const counts: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]));
      for (const a of rows) counts[keyOf(a)] = (counts[keyOf(a)] ?? 0) + 1;
      const acks = rows.map(ackSeconds).filter((x): x is number => x !== null);
      return { total: rows.length, counts, false_alarms: rows.filter((a) => a.status === 'false_alarm').length, acknowledged: rows.filter((a) => a.status !== 'open').length, median_ack_seconds: median(acks) };
    };
    return reply({
      tenant_id: tenantOf(ctx), from: iso(r.from), to: iso(r.to), timezone: 'Asia/Kolkata', bucket, group_by: groupBy,
      groups: keys.map((k) => ({ key: k, label: labelOf(k) })),
      buckets: starts.map((s) => ({ start: iso(s), ...stats(alerts.filter((a) => { const at = Date.parse(a.created_at ?? ''); return at >= s && at < s + ms; })) })),
      totals: stats(alerts),
    });
  }),
  mockRoute('get', '/analytics/alerts/heatmap', 'alert:read', ({ ctx, db, query, reply }) => {
    const r = range(query, 30);
    if (r instanceof Response) return r;
    const cells = new Map<string, { weekday: number; hour: number; count: number; by_severity: Record<string, number> }>();
    for (let wd = 0; wd < 7; wd++) for (let h = 0; h < 24; h++) cells.set(`${wd}:${h}`, { weekday: wd, hour: h, count: 0, by_severity: {} });
    for (const a of alertsIn(db, ctx, query, r.from, r.to)) {
      const local = new Date(Date.parse(a.created_at ?? '') + IST_MS);
      const c = cells.get(`${(local.getUTCDay() + 6) % 7}:${local.getUTCHours()}`)!;
      c.count += 1;
      c.by_severity[a.severity ?? 'info'] = (c.by_severity[a.severity ?? 'info'] ?? 0) + 1;
    }
    const list = [...cells.values()];
    return reply({ tenant_id: tenantOf(ctx), from: iso(r.from), to: iso(r.to), timezone: 'Asia/Kolkata', max: Math.max(0, ...list.map((c) => c.count)), cells: list });
  }),
  mockRoute('get', '/analytics/footfall', 'report:read', ({ ctx, db, query, reply }) => {
    const r = range(query, 7);
    if (r instanceof Response) return r;
    const bucket = bucketOf(query, r.from, r.to);
    const site = query.get('site_id');
    const sites = scope(db.sites, ctx).filter((s) => !site || s.id === site).filter((s) => s.kind === 'showroom' || s.kind === 'shop');
    const ms = bucketMs(bucket);
    const rows: ResponseOf<'/analytics/footfall', 'get'>['buckets'] = [];
    let entries = 0;
    let bills = 0;
    const byHour = new Map<number, number>();
    for (const s of sites) {
      for (const start of bucketStarts(r.from, r.to, bucket)) {
        // Hourly rhythm in IST: closed before 10:00 and after 21:00, peaks at 12:00 and 18:00.
        let e = 0;
        for (let t = start; t < start + ms && t < r.to; t += HOUR) {
          const h = new Date(t + IST_MS).getUTCHours();
          const open = h >= 10 && h < 21;
          const shape = open ? 18 + 22 * Math.exp(-((h - 12) ** 2) / 4) + 30 * Math.exp(-((h - 18) ** 2) / 3) : 0;
          const v = Math.round(shape * (0.8 + noise(s.id ?? '', t / HOUR) * 0.4));
          e += v;
          byHour.set(h, (byHour.get(h) ?? 0) + v);
        }
        const b = Math.round(e * (0.22 + noise(`${s.id}b`, start / HOUR) * 0.1));
        entries += e;
        bills += b;
        rows.push({ start: iso(start), site_id: s.id ?? null, entries: e, exits: Math.max(0, e - Math.round(e * 0.02)), peak_occupancy: e ? Math.round(e / (bucket === 'hour' ? 2 : 14)) : 0, bills: b, conversion_rate: e ? Math.round((b / e) * 1000) / 1000 : null });
      }
    }
    const peak = [...byHour.entries()].sort((a, b) => b[1] - a[1])[0];
    return reply({
      tenant_id: tenantOf(ctx), from: iso(r.from), to: iso(r.to), timezone: 'Asia/Kolkata', bucket,
      sites: sites.map((s) => ({ site_id: s.id ?? '', name: s.name ?? '' })),
      buckets: rows,
      totals: { entries, exits: Math.max(0, entries - Math.round(entries * 0.02)), bills: sites.length ? bills : null, conversion_rate: entries ? Math.round((bills / entries) * 1000) / 1000 : null, peak_hour: peak && peak[1] > 0 ? peak[0] : null },
    });
  }),
  mockRoute('get', '/analytics/response-times', 'alert:read', ({ ctx, db, query, reply }) => {
    const r = range(query, 7);
    if (r instanceof Response) return r;
    const bucket = bucketOf(query, r.from, r.to);
    const groupBy = (['severity', 'site', 'user'] as const).find((g) => g === query.get('group_by')) ?? 'severity';
    const alerts = alertsIn(db, ctx, query, r.from, r.to);
    const stats = (rows: T.Alert[]) => {
      const acks = rows.map(ackSeconds).filter((x): x is number => x !== null);
      const resolves = rows.filter((a) => a.resolved_at && a.created_at).map((a) => (Date.parse(a.resolved_at!) - Date.parse(a.created_at!)) / 1000);
      return { alerts: rows.length, acknowledged: acks.length, escalated: rows.filter((a) => a.status === 'escalated' || (a.escalation_level ?? 0) > 0).length, p50_ack_seconds: median(acks), p90_ack_seconds: pct(acks, 0.9), p50_resolve_seconds: median(resolves) };
    };
    const ms = bucketMs(bucket);
    const keyOf = (a: T.Alert) => (groupBy === 'severity' ? (a.severity ?? 'info') : groupBy === 'site' ? (a.site_id ?? '') : (a.acknowledged_by ?? 'unacknowledged'));
    const keys = [...new Set(alerts.map(keyOf))].sort();
    const label = (k: string) => (groupBy === 'site' ? (db.sites.find((s) => s.id === k)?.name ?? null) : groupBy === 'user' ? (db.users.find((u) => u.id === k)?.full_name ?? null) : null);
    return reply({
      tenant_id: tenantOf(ctx), from: iso(r.from), to: iso(r.to), timezone: 'Asia/Kolkata', bucket, group_by: groupBy,
      buckets: bucketStarts(r.from, r.to, bucket).map((s) => ({ start: iso(s), ...stats(alerts.filter((a) => { const at = Date.parse(a.created_at ?? ''); return at >= s && at < s + ms; })) })),
      groups: keys.map((k) => ({ key: k, label: label(k), ...stats(alerts.filter((a) => keyOf(a) === k)) })),
      totals: stats(alerts),
    });
  }),
  mockRoute('get', '/analytics/cameras/uptime', 'camera:read', ({ ctx, db, query, reply }) => {
    const r = range(query, 7);
    if (r instanceof Response) return r;
    const site = query.get('site_id');
    const cams = scope(db.cameras, ctx).filter((c) => !site || c.site_id === site);
    const days = bucketStarts(r.from, r.to, 'day');
    const rows = cams.map((c) => {
      const down = c.status === 'offline' || c.status === 'unreachable' || c.status === 'tampered' || c.status === 'auth_failed';
      const daily = days.map((d, i) => {
        const base = 1 - noise(c.id ?? '', i) * 0.03;
        const today = i === days.length - 1;
        return { date: new Date(d + IST_MS).toISOString().slice(0, 10), uptime_pct: Math.round((today && down ? Math.min(base, 0.82) : base) * 1000) / 10 };
      });
      const avg = daily.length ? daily.reduce((s, x) => s + x.uptime_pct, 0) / daily.length : null;
      const offline = Math.round(((100 - (avg ?? 100)) / 100) * (r.to - r.from) / 1000);
      return { camera_id: c.id ?? '', site_id: c.site_id ?? '', name: c.name ?? '', status: c.status ?? 'offline', uptime_pct: avg === null ? null : Math.round(avg * 10) / 10, offline_seconds: offline, outages: daily.filter((x) => x.uptime_pct < 99).length, daily };
    });
    const fleet = rows.length ? Math.round((rows.reduce((s, x) => s + (x.uptime_pct ?? 0), 0) / rows.length) * 10) / 10 : null;
    return reply({ tenant_id: tenantOf(ctx), from: iso(r.from), to: iso(r.to), timezone: 'Asia/Kolkata', fleet_uptime_pct: fleet, cameras: rows });
  }),

  // ---- shared / self ------------------------------------------------------------------
  mockRoute('get', '/me/sessions', null, ({ ctx, db, reply }) => {
    const revoked = new Set(platformStore(db).revokedSessions);
    const now = Date.now();
    const all = [
      { id: `sess-${ctx.actor.id.slice(-4)}-web`, current: true, device: 'Chrome on Windows', user_agent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0', ip_masked: '49.204.xxx.xxx', city: 'Chennai', aal: 'aal2' as const, created_at: iso(now - 3 * HOUR), last_seen_at: iso(now - 60_000) },
      { id: `sess-${ctx.actor.id.slice(-4)}-android`, current: false, device: 'WatchMAN app · Pixel 8', user_agent: 'WatchMAN/1.0.0 (Android 15)', ip_masked: '157.51.xxx.xxx', city: 'Chennai', aal: 'aal1' as const, created_at: iso(now - 9 * DAY), last_seen_at: iso(now - 25 * 60_000) },
      { id: `sess-${ctx.actor.id.slice(-4)}-old`, current: false, device: 'Safari on iPad', user_agent: 'Mozilla/5.0 (iPad; CPU OS 18_1) Safari/605.1', ip_masked: '106.200.xxx.xxx', city: 'Coimbatore', aal: 'aal1' as const, created_at: iso(now - 26 * DAY), last_seen_at: iso(now - 6 * DAY) },
    ];
    return reply({ items: all.filter((s) => !revoked.has(s.id)) });
  }),
  mockRoute('delete', '/me/sessions/{id}', null, ({ ctx, db, params, reply }) => {
    if (!params.id!.startsWith(`sess-${ctx.actor.id.slice(-4)}-`)) return notFound();
    if (params.id!.endsWith('-web')) return problem(409, 'conflict', 'use sign out to end the current session', 'session.current');
    platformStore(db).revokedSessions.push(params.id!);
    audit(db, ctx, 'auth.session_revoked', 'sessions', params.id ?? null);
    return reply(undefined, 204);
  }),
  mockRoute('patch', '/me', null, async ({ ctx, db, body, reply }) => {
    const b = await body();
    if (b.display_name !== undefined && (typeof b.display_name !== 'string' || !b.display_name.trim())) return invalid('display_name must not be empty');
    if (b.locale !== undefined && b.locale !== 'en' && b.locale !== 'ta') return invalid('locale must be en or ta');
    const u = db.users.find((x) => x.id === ctx.user.id);
    if (!u) return notFound();
    if (typeof b.display_name === 'string') u.full_name = b.display_name.trim();
    if (b.locale === 'en' || b.locale === 'ta') u.locale = b.locale;
    const prof = (platformStore(db).profile[u.id] ??= {});
    if (typeof b.timezone === 'string') prof.timezone = b.timezone;
    if (typeof b.whatsapp_opted_out === 'boolean') prof.whatsapp_opted_out = b.whatsapp_opted_out;
    audit(db, ctx, 'profile.update', 'profiles', u.id);
    const me = { ...ctx.me, display_name: u.full_name, locale: u.locale };
    return reply({ ...me, profile: { ...me.profile, full_name: u.full_name, locale: u.locale, timezone: prof.timezone ?? 'Asia/Kolkata', whatsapp_opted_out: prof.whatsapp_opted_out ?? false } });
  }),
  mockRoute('get', '/status', null, ({ db, reply }) => {
    const now = Date.now();
    const platformIncidents = db.incidents.filter((i) => i.kind === 'platform');
    const open = platformIncidents.filter((i) => i.status !== 'resolved' && i.status !== 'closed');
    const L = (en: string, ta: string) => ({ en, ta });
    return reply({
      status: open.length ? 'degraded' : 'operational', updated_at: iso(now),
      components: [
        { key: 'alerts', name: L('Alerts & WhatsApp delivery', 'எச்சரிக்கைகள் & வாட்ஸ்அப் அனுப்புதல்'), status: open.length ? 'degraded' : 'operational' },
        { key: 'video', name: L('Live video & clips', 'நேரடி வீடியோ & கிளிப்புகள்'), status: 'operational' },
        { key: 'ai', name: L('AI verification & assistant', 'AI சரிபார்ப்பு & உதவியாளர்'), status: 'operational' },
        { key: 'panel', name: L('Web panel & mobile app', 'இணைய பேனல் & மொபைல் ஆப்'), status: 'operational' },
      ],
      incidents: platformIncidents.slice(0, 5).map((i) => ({
        id: i.id ?? '', title: L(i.title ?? 'Incident', i.title ?? 'சம்பவம்'), status: i.status === 'resolved' || i.status === 'closed' ? 'resolved' as const : i.status === 'monitoring' ? 'monitoring' as const : 'investigating' as const,
        impact: i.status === 'resolved' || i.status === 'closed' ? 'operational' as const : 'degraded' as const, started_at: i.started_at ?? i.created_at ?? iso(now), resolved_at: i.resolved_at ?? null,
        updates: [{ at: i.started_at ?? i.created_at ?? iso(now), body: L('We are investigating reports of delayed alerts.', 'தாமதமான எச்சரிக்கைகள் பற்றி ஆராய்ந்து வருகிறோம்.') }],
      })),
      maintenance: db.maintenance.filter((m) => !m.cancelled_at && Date.parse(m.ends_at ?? '') > now).slice(0, 5).map((m) => ({ id: m.id ?? '', starts_at: m.starts_at ?? iso(now), ends_at: m.ends_at ?? iso(now), reason: m.reason ?? '', scope: m.site_id ? 'site' as const : m.tenant_id ? 'tenant' as const : 'platform' as const })),
    });
  }),

  // ---- organisation -------------------------------------------------------------------
  mockRoute('post', '/staff/{id}/face-templates', 'face_template:write', async ({ ctx, db, params, request, reply }) => {
    const s = findScoped(db.staff, ctx, params.id!);
    if (!s) return notFound();
    const consent = db.staffConsents.find((c) => c.staff_id === s.id && c.purpose === 'face_attendance' && !c.withdrawn_at);
    if (!consent) return problem(409, 'conflict', 'an active face_attendance consent is required before enrolment (P10)', 'face.no_consent');
    audit(db, ctx, 'staff.face_enrol', 'staff', s.id ?? null);
    // Demo: a file whose name contains a contract reason (e.g. "ravi-blurry.jpg") is rejected with it —
    // too_large / unsupported_type at the POST pre-check, the rest by the "worker" in the job result.
    const form = await request.clone().formData().catch(() => null);
    const names = form ? form.getAll('photos').map((f) => (typeof f === 'string' ? f : f.name)) : ['1.jpg', '2.jpg', '3.jpg'];
    const reasonOf = (n: string) => FACE_REASONS.find((r) => n.toLowerCase().includes(r));
    const pre: FaceRejection[] = [];
    const worker: FaceRejection[] = [];
    names.forEach((n, index) => {
      const reason = reasonOf(n);
      if (reason === 'too_large' || reason === 'unsupported_type') pre.push({ index, reason });
      else if (reason) worker.push({ index, reason });
    });
    const job = { staff_id: s.id ?? '', job_id: crypto.randomUUID(), accepted: names.length - pre.length, worker, pre, created: Date.now() };
    faceJobs.set(job.job_id, job);
    return reply({ staff_id: job.staff_id, job_id: job.job_id, status: job.accepted ? 'queued' : 'failed', accepted: job.accepted, rejected: pre }, 202);
  }),
  mockRoute('get', '/staff/{id}/face-templates/jobs/{job_id}', 'staff:read', ({ ctx, db, params, reply }) => {
    const s = findScoped(db.staff, ctx, params.id!);
    const job = faceJobs.get(params.job_id ?? '');
    if (!s || !job || job.staff_id !== s.id) return notFound();
    const elapsed = Date.now() - job.created;
    const done = elapsed >= FACE_JOB_MS;
    const templates = done ? job.accepted - job.worker.length : 0;
    const status = !done ? (elapsed < FACE_JOB_MS / 3 ? 'queued' : 'processing') : templates > 0 ? 'enrolled' : 'failed';
    return reply({
      staff_id: job.staff_id, job_id: job.job_id, status, accepted: job.accepted, templates,
      rejected: done ? [...job.pre, ...job.worker].sort((a, b) => a.index - b.index) : job.pre,
      error: status === 'failed' ? 'no_usable_face' : null, created_at: iso(job.created), finished_at: done ? iso(job.created + FACE_JOB_MS) : null,
    });
  }),
  mockRoute('post', '/subscriptions/{id}/plan-change', 'tenant:write', async ({ ctx, db, params, body, reply }) => {
    const sub = findScoped(db.subscriptions, ctx, params.id!);
    if (!sub) return notFound();
    const b = await body();
    const plan = db.plans.find((p) => p.id === b.plan_id && p.active !== false);
    if (!plan) return invalid('unknown plan_id');
    if (plan.id === sub.plan_id) return problem(409, 'conflict', 'the subscription is already on this plan', 'plan.same');
    const current = db.plans.find((p) => p.id === sub.plan_id);
    const cams = scope(db.cameras, ctx).length;
    const price = (plan.price_paise ?? 0) * Math.max(1, cams);
    const diff = price - (current?.price_paise ?? 0) * Math.max(1, cams);
    const effective = b.effective === 'next_cycle' ? 'next_cycle' : 'now';
    const downgradeBelowUsage = (plan.max_cameras ?? Infinity) < cams;
    const proration = effective === 'now' ? Math.max(0, Math.round(diff / 2)) : 0;
    const status = b.dry_run ? 'preview' : downgradeBelowUsage ? 'requested' : 'applied';
    if (status === 'applied') {
      sub.plan_id = plan.id;
      audit(db, ctx, 'subscription.plan_change', 'subscriptions', sub.id ?? null, { plan_id: plan.id });
    }
    return reply({ subscription_id: sub.id ?? '', current_plan_id: current?.id ?? sub.plan_id ?? '', plan_id: plan.id ?? '', effective, effective_at: effective === 'now' ? nowIso() : (sub.current_period_end ?? nowIso()), proration_paise: proration, new_monthly_paise: price, gst_paise: Math.round(price * 0.18), status, requires_approval: downgradeBelowUsage, ticket_id: status === 'requested' ? crypto.randomUUID() : null });
  }),
  mockRoute('post', '/invoices/{id}/payment-link', 'billing:read', ({ ctx, db, params, reply }) => {
    const inv = findScoped(db.invoices, ctx, params.id!);
    if (!inv) return notFound();
    if (inv.status === 'paid' || inv.status === 'void' || inv.status === 'draft') return problem(409, 'conflict', `invoice is ${inv.status}`, 'invoice.not_payable');
    const due = (inv.total_paise ?? 0) - (inv.amount_paid_paise ?? 0);
    const linkId = `plink_${(inv.id ?? '').slice(-10)}`;
    audit(db, ctx, 'invoice.payment_link', 'invoices', inv.id ?? null);
    return reply({ invoice_id: inv.id ?? '', provider: 'razorpay', link_id: linkId, url: `https://rzp.io/i/${linkId}`, amount_paise: Math.max(due, 0), expires_at: iso(Date.now() + 7 * DAY) }, 201);
  }),
  mockRoute('post', '/integrations/{id}/test', 'integration:write', ({ ctx, db, params, reply }) => {
    const integ = findScoped(db.integrations, ctx, params.id!);
    if (!integ) return notFound();
    const url = asString(asRecord(integ.config).url);
    const ok = integ.status !== 'disabled' && (integ.kind !== 'webhook' || url.startsWith('https://'));
    audit(db, ctx, 'integration.test', 'integrations', integ.id ?? null, { ok });
    return reply({ integration_id: integ.id ?? '', ok, status_code: ok ? 200 : integ.kind === 'webhook' ? 502 : null, latency_ms: ok ? 184 : null, error: ok ? null : integ.status === 'disabled' ? 'integration is disabled' : 'endpoint did not answer 2xx', request_id: `req_${crypto.randomUUID().slice(0, 8)}`, tested_at: nowIso() });
  }),

  // ---- super-admin ----------------------------------------------------------------------
  mockRoute('get', '/admin/dlq', 'platform:ops', ({ db, reply }) => {
    const now = Date.now();
    const subjects = db.dlq.map((d, i) => ({
      subject: d.subject, origin: d.subject.replace(/^wm\.dlq\./, ''), count: d.count, oldest_at: iso(now - (i + 2) * HOUR), newest_at: iso(now - (i + 1) * 20 * 60_000),
      last_error: 'whatsapp: template rejected (131026 message undeliverable)',
      samples: Array.from({ length: Math.min(d.count, 3) }, (_, k) => ({ seq: 1000 + i * 10 + k, received_at: iso(now - (k + 1) * 30 * 60_000), attempts: 8, error: 'max_deliver exceeded', tenant_id: db.tenants[k % db.tenants.length]?.id ?? null, preview: '{"alert_id":"…","rule_id":"jewellery.counter.tray_out_too_long","severity":"high"}' })),
    }));
    return reply({ at: iso(now), total: subjects.reduce((s, x) => s + x.count, 0), subjects });
  }),
  mockRoute('get', '/admin/stream-fleet', 'platform:ops', ({ db, reply }) => {
    const shards = [0, 1, 2].map((index) => {
      const cams = db.cameras.filter((c, i) => i % 3 === index);
      const online = cams.filter((c) => c.status === 'online' || c.status === 'degraded').length;
      return { index, instance: `stream-gateway-${index}`, status: index === 2 && online < cams.length - 2 ? 'degraded' as const : 'ok' as const, cameras: cams.length, cameras_online: online, cpu_percent: 31 + index * 12.5, mem_mib: 820 + index * 140, spool_bytes: index === 1 ? 52_428_800 : 0, version: '1.4.2', last_seen_at: nowIso() };
    });
    const st = (s: string) => db.cameras.filter((c) => c.status === s).length;
    return reply({ at: nowIso(), shards, totals: { cameras: db.cameras.length, online: st('online'), degraded: st('degraded'), offline: db.cameras.length - st('online') - st('degraded') } });
  }),
  mockRoute('get', '/admin/whatsapp/templates', 'platform:ops', ({ reply }) =>
    reply({
      at: nowIso(),
      phone_numbers: [{ phone_number_id: '1098765432101', display_last4: '4321', quality_rating: 'GREEN', messaging_limit: 'TIER_10K' }],
      templates: [
        { name: 'wm_alert_v3', language: 'en', category: 'utility', status: 'approved', quality: 'high', sent_24h: 1240, failed_24h: 6, delivered_rate: 0.982, read_rate: 0.874, last_rejection_reason: null, updated_at: iso(Date.now() - 20 * DAY) },
        { name: 'wm_alert_v3', language: 'ta', category: 'utility', status: 'approved', quality: 'high', sent_24h: 2110, failed_24h: 11, delivered_rate: 0.979, read_rate: 0.902, last_rejection_reason: null, updated_at: iso(Date.now() - 20 * DAY) },
        { name: 'wm_daily_digest', language: 'ta', category: 'utility', status: 'paused', quality: 'low', sent_24h: 0, failed_24h: 0, delivered_rate: null, read_rate: null, last_rejection_reason: 'Paused by Meta: low quality rating (users blocked or reported)', updated_at: iso(Date.now() - DAY) },
        { name: 'wm_payment_due', language: 'en', category: 'utility', status: 'rejected', quality: 'unknown', sent_24h: 0, failed_24h: 0, delivered_rate: null, read_rate: null, last_rejection_reason: 'INVALID_FORMAT: variable at the start of the body', updated_at: iso(Date.now() - 2 * DAY) },
      ],
    })),
  mockRoute('get', '/admin/models', 'platform:ops', ({ db, reply }) => {
    const store = platformStore(db);
    if (!store.models.length) store.models = seedModels();
    return reply({ items: store.models });
  }),
  mockRoute('post', '/admin/models/{id}/rollout', 'platform:ops', async ({ ctx, db, params, body, reply }) => {
    const store = platformStore(db);
    if (!store.models.length) store.models = seedModels();
    const m = store.models.find((x) => x.id === params.id);
    if (!m) return notFound();
    const b = await body();
    if (typeof b.reason !== 'string' || b.reason.trim().length < 3) return invalid('reason is required');
    const stage = asString(b.stage);
    if (stage === 'rollback') {
      if (m.stage === 'shadow' || m.stage === 'retired') return problem(409, 'conflict', `a ${m.stage} model cannot be rolled back`, 'model.not_live');
      m.stage = 'retired';
      m.canary_percent = 0;
    } else if (stage === 'canary') {
      const p = asNumber(b.canary_percent) ?? 10;
      if (p <= 0 || p >= 100) return invalid('canary_percent must be between 1 and 99');
      m.stage = 'canary';
      m.canary_percent = p;
      m.tenant_ids = asArray(b.tenant_ids).filter(isUuid);
    } else if (stage === 'ga' || stage === 'shadow') {
      m.stage = stage;
      m.canary_percent = stage === 'ga' ? 100 : 0;
    } else return invalid('stage must be shadow, canary, ga or rollback');
    m.promoted_at = nowIso();
    audit(db, ctx, 'model.rollout', 'models', null, { model: m.id, stage, reason: b.reason });
    return reply(m);
  }),

  // ---- dealer / technician ----------------------------------------------------------------
  mockRoute('get', '/inventory', ['dealer:read', 'survey:read'], ({ ctx, db, query, reply }) => {
    const dealer = db.dealers[0]?.id ?? null;
    const tech = db.users.find((u) => u.role === 'technician')?.id ?? null;
    const at = iso(Date.now() - 2 * DAY);
    const rows: ResponseOf<'/inventory', 'get'>['items'] = [
      { id: '00000000-0000-4000-8070-000000000001', sku: 'WM-CONN-1', name: 'WatchMAN connector (WireGuard)', kind: 'connector', serial: 'WMC-24-00817', status: 'in_stock', dealer_id: dealer, technician_id: null, site_id: null, tenant_id: null, updated_at: at },
      { id: '00000000-0000-4000-8070-000000000002', sku: 'WM-CONN-1', name: 'WatchMAN connector (WireGuard)', kind: 'connector', serial: 'WMC-24-00818', status: 'assigned', dealer_id: dealer, technician_id: tech, site_id: null, tenant_id: null, updated_at: at },
      { id: '00000000-0000-4000-8070-000000000003', sku: 'WM-CONN-1', name: 'WatchMAN connector (WireGuard)', kind: 'connector', serial: 'WMC-24-00544', status: 'installed', dealer_id: dealer, technician_id: tech, site_id: db.sites[0]?.id ?? null, tenant_id: db.sites[0]?.tenant_id ?? null, updated_at: at },
      { id: '00000000-0000-4000-8070-000000000004', sku: 'HK-DS-2CD1043', name: 'Hikvision 4 MP dome', kind: 'camera', serial: null, status: 'in_stock', dealer_id: dealer, technician_id: null, site_id: null, tenant_id: null, updated_at: at },
      { id: '00000000-0000-4000-8070-000000000005', sku: 'POE-8P', name: '8-port PoE switch', kind: 'poe_switch', serial: 'POE8-1188', status: 'rma', dealer_id: dealer, technician_id: null, site_id: null, tenant_id: null, updated_at: at },
      { id: '00000000-0000-4000-8070-000000000006', sku: 'CAT6-305', name: 'Cat6 cable box (305 m)', kind: 'cable', serial: null, status: 'assigned', dealer_id: dealer, technician_id: tech, site_id: null, tenant_id: null, updated_at: at },
    ];
    const isTech = ctx.perms.has('survey:read') && !ctx.perms.has('dealer:read');
    const status = query.get('status');
    const kind = query.get('kind');
    return reply({ items: rows.filter((r) => (!isTech || r.technician_id === ctx.user.id) && (!status || r.status === status) && (!kind || r.kind === kind)) });
  }),
];
