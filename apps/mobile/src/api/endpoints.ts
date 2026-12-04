/**
 * Typed gateway endpoints used by the app. Paths are listed here (and only here)
 * so they can be checked against contracts/openapi.yaml (+ RESOLUTIONS-v1.1 R7).
 *
 * Endpoint status vs contract (see README "Contract alignment"):
 *  - In openapi.yaml: /me, /alerts, /alerts/{id}, /alerts/{id}/ack|false-alarm|real-incident|escalate,
 *    /cameras, /clips/{id}/url, /emergency (GET/POST), /emergency/{id} (DELETE), /reports/summary,
 *    /site-surveys (POST), /recorders (POST), /alerts/{id}/snapshot-url (v1.2 signed snapshot, 5 min).
 *  - Added by R7 (not yet in the generated spec): /assistant/query, /push/subscriptions,
 *    /notification-settings, /recorders/test.
 *  - Requested contract additions (mobile-only needs): /cameras/{id}/snapshot, /sites/{id}/health,
 *    /assistant/query multipart voice, /technician/jobs[/{id}], /site-surveys/photos,
 *    /technician/speed-test, /site-connectors/enrollment.
 */
import { Platform } from 'react-native';
import { z } from 'zod';

import type { ApiClient } from './client';
import {
  ActiveEmergencies,
  AlertPage,
  Alert,
  AssistantReply,
  CameraList,
  ConnectorProvisioning,
  DailySummary,
  DvrTestResult,
  JobList,
  Job,
  Me,
  NotificationPrefs,
  Panic,
  SignedUrl,
  SiteHealth,
  Snapshot,
  SpeedTestResult,
  SurveyAccepted,
  UploadResult,
  type AckAction,
  type AckRequest,
  type AckResponse,
  type ActiveEmergency,
  type DvrBrand,
  type DvrTestRequest,
  type EmergencyRequest,
  type EmergencyState,
  type PushTokenRegistration,
  type SurveySubmission,
  type ToggleAction,
} from './types';

import {
  AlertThread,
  AlertThreadPage,
  AppearanceResults,
  ArmState,
  type ArmRequest,
  FaceEnrolResult,
  FaceJob,
  StaffPage,
  Bandwidth,
  CameraQuality,
  ChecklistConfig,
  ChecklistRunPage,
  ClipPage,
  Dashboard,
  DeliveryPage,
  DeterrenceMessagePage,
  DeterrenceTrigger,
  Drill,
  DrillPage,
  EmergencyConfig,
  EscalationPolicyPage,
  EscrowObjectPage,
  EscrowStatus,
  EventPage,
  EventRow,
  EvidencePack,
  EvidencePackPage,
  InboxPage,
  LiveSession,
  LiveShare,
  LiveSharePage,
  PartList,
  PlacementScore,
  PlatformStatus,
  Playback,
  RecorderHealth,
  RecorderPage,
  Recordings,
  SchedulePage,
  Schedule,
  SessionPage,
  SitePage,
  SnoozePage,
  Snooze,
  Timeseries,
} from './types-ext';

const enc = encodeURIComponent;

export type AlertFilter = { status?: 'open' | 'all'; site_id?: string; severity?: string; camera_id?: string; from?: string; to?: string; cursor?: string | null; limit?: number };

export type FileRef = { uri: string; name: string; type: string };

const ACK_PATH: Record<AckAction, string> = { ack: 'ack', false_alarm: 'false-alarm', real_incident: 'real-incident', escalate: 'escalate' };
const ACK_STATUS: Record<AckAction, AckResponse['status']> = {
  ack: 'acknowledged',
  false_alarm: 'false_alarm',
  real_incident: 'real_incident',
  escalate: 'escalated',
};

/** Gateway `vendor` enum for recorders. */
export const VENDOR: Record<DvrBrand, string> = { xmeye: 'xmeye', dahua: 'dahua', hikvision: 'hikvision', cpplus: 'cpplus', prama: 'prama', onvif: 'onvif', other: 'generic' };

/** Derives the effective state for a site from the active emergency list (tenant-wide entries apply too). */
export function emergencyStateFor(siteId: string, items: readonly ActiveEmergency[]): EmergencyState {
  const applies = (e: ActiveEmergency) => {
    const scopeType = typeof e.scope === 'string' ? e.scope : e.scope?.type;
    const sid = e.site_id ?? (typeof e.scope === 'object' ? e.scope?.site_id : null);
    return scopeType === 'tenant' || scopeType === 'global' || sid === siteId;
  };
  const active = items.filter(applies);
  const find = (a: ToggleAction) => active.find((e) => e.action === a);
  const ids: EmergencyState['ids'] = {};
  for (const a of ['mute', 'pause_analysis', 'lockdown'] as const) {
    const e = find(a);
    if (e) ids[a] = e.emergency_id;
  }
  const untils = active.map((e) => e.until).filter((u): u is string => !!u).sort();
  return {
    scope: { type: 'site', id: siteId },
    muted: !!ids.mute,
    analysis_paused: !!ids.pause_analysis,
    lockdown: !!ids.lockdown,
    until: untils[0] ?? null,
    ids,
  };
}

/** GET /site-surveys/{id}: only what job completion needs. */
const SurveyRow = z.object({ id: z.string(), checklist: z.record(z.string(), z.unknown()).nullable().optional(), updated_at: z.string().nullable().optional() });

/**
 * The pad's SVG (viewBox 0 0 320 160, one <path> per stroke) as the single path in the web signature
 * viewBox (0 0 300 120) that the technician console and the completion record render.
 */
export function signaturePath(svg: string): string {
  const ds = [...svg.matchAll(/\sd="([^"]+)"/g)].map((m) => m[1]!);
  const sx = 300 / 320;
  const sy = 120 / 160;
  return ds
    .map((d) => d.replace(/([ML])\s*(-?[\d.]+)\s+(-?[\d.]+)/g, (_m, c: string, x: string, y: string) => `${c}${(Number(x) * sx).toFixed(1)} ${(Number(y) * sy).toFixed(1)}`))
    .join(' ')
    .trim();
}

export function createApi(client: ApiClient) {
  const activeEmergencies = (includeEnded = false) =>
    client.request('/emergency', { schema: ActiveEmergencies, query: { include_ended: includeEnded ? 'true' : undefined } });
  const findPanic = async (panicId: string) => {
    const list = await activeEmergencies(true);
    const row = list.items.find((e) => e.emergency_id === panicId);
    return Panic.parse(row ?? { id: panicId, status: 'expired' });
  };

  return {
    me: () => client.request('/me', { schema: Me }),

    /* Alerts */
    listAlerts: (p: AlertFilter = {}) =>
      client.request('/alerts', {
        schema: AlertPage,
        query: { cursor: p.cursor, limit: p.limit ?? 50, status: p.status === 'open' ? 'open' : undefined, site_id: p.site_id, severity: p.severity, camera_id: p.camera_id, from: p.from, to: p.to },
      }),
    getAlert: (id: string) => client.request(`/alerts/${enc(id)}`, { schema: Alert }),
    /** POST /alerts/{id}/{ack|false-alarm|real-incident|escalate}; the response is an untyped Object in the spec. */
    ackAlert: async (id: string, req: AckRequest, idempotencyKey?: string): Promise<AckResponse> => {
      await client.request(`/alerts/${enc(id)}/${ACK_PATH[req.action]}`, {
        method: 'POST',
        body: req.note ? { note: req.note } : {},
        schema: z.unknown(),
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      return { alert_id: id, status: ACK_STATUS[req.action], acked_at: new Date().toISOString() };
    },
    clipUrl: (clipId: string) => client.request(`/clips/${enc(clipId)}/url`, { schema: SignedUrl, retries: 1 }),
    /** GET /alerts/{id}/snapshot-url — signed (5 min), tenant-prefix checked and audited by the gateway. */
    alertSnapshotUrl: (alertId: string) => client.request(`/alerts/${enc(alertId)}/snapshot-url`, { schema: SignedUrl, retries: 1 }),

    /* Cameras & sites */
    listCameras: (siteId?: string) => client.request('/cameras', { schema: CameraList, query: { site_id: siteId, limit: 200 } }),
    cameraSnapshot: (cameraId: string) =>
      client.request(`/cameras/${enc(cameraId)}/snapshot`, { schema: Snapshot, query: { quality: 'sub' }, retries: 0 }),
    siteHealth: (siteId: string) => client.request(`/sites/${enc(siteId)}/health`, { schema: SiteHealth }),
    dailySummary: (p: { site_id?: string; date?: string }) =>
      client.request('/reports/summary', { schema: DailySummary, query: { ...p, period: 'day' } }),

    /* Emergency (POST /emergency, DELETE /emergency/{id}) */
    triggerPanic: (siteId: string, idempotencyKey: string, reason = 'SOS from WatchMAN mobile app') =>
      client.request('/emergency', {
        method: 'POST',
        body: { action: 'panic', scope: 'site', site_id: siteId, reason, duration_minutes: 30 } satisfies EmergencyRequest,
        schema: Panic,
        idempotencyKey,
        timeoutMs: 10_000,
        retries: 4,
      }),
    getPanic: (panicId: string) => findPanic(panicId),
    cancelPanic: async (panicId: string, reason: string) => {
      await client.request(`/emergency/${enc(panicId)}`, { method: 'DELETE', query: { reason }, schema: z.unknown() });
      return Panic.parse({ ...(await findPanic(panicId)), panic_id: panicId, status: 'cancelled' });
    },
    emergencyList: () => activeEmergencies(),
    emergencyState: async (siteId: string) => emergencyStateFor(siteId, (await activeEmergencies()).items),
    startEmergency: (req: EmergencyRequest) => client.request('/emergency', { method: 'POST', body: req, schema: z.unknown() }),
    endEmergency: (emergencyId: string, reason: string) =>
      client.request(`/emergency/${enc(emergencyId)}`, { method: 'DELETE', query: { reason }, schema: z.unknown() }),

    /* Assistant (R7: gateway proxies ai-brain /v1/assistant/query) */
    assistantText: (p: { text: string; locale: 'en' | 'ta'; conversation_id?: string }) =>
      client.request('/assistant/query', { method: 'POST', body: p, schema: AssistantReply, timeoutMs: 30_000, retries: 1 }),
    assistantVoice: (p: { audio: FileRef; locale: 'en' | 'ta'; conversation_id?: string; duration_s: number }) => {
      const form = new FormData();
      // React Native's FormData accepts {uri,name,type} file descriptors.
      form.append('audio', p.audio as unknown as Blob);
      form.append('locale', p.locale);
      form.append('audio_duration_s', String(Math.round(p.duration_s)));
      form.append('audio_mime', p.audio.type);
      if (p.conversation_id) form.append('conversation_id', p.conversation_id);
      return client.request('/assistant/query', { method: 'POST', form, schema: AssistantReply, timeoutMs: 45_000, retries: 1 });
    },

    /* Push subscriptions (R6/R7) & notification settings */
    registerPushToken: (reg: PushTokenRegistration) =>
      client.request('/push/subscriptions', {
        method: 'POST',
        body: { platform: reg.provider, token: reg.token, locale: reg.locale, device_id: reg.device_id, os: reg.platform, app_version: reg.app_version },
        schema: z.unknown(),
      }),
    unregisterPushToken: (token: string) => client.request('/push/subscriptions', { method: 'DELETE', query: { token } }),
    getNotificationPrefs: () => client.request('/notification-settings', { schema: NotificationPrefs }),
    putNotificationPrefs: (prefs: NotificationPrefs) =>
      client.request('/notification-settings', { method: 'PUT', body: prefs, schema: NotificationPrefs }),

    /* Staff face enrolment (P10: needs an active face_attendance consent; reasons per contracts/schemas/face.enrol.result.json) */
    listStaff: (q?: string) => client.request('/staff', { schema: StaffPage, query: { active: true, limit: 100, q } }),
    enrolFace: async (staffId: string, photos: { uri: string; name: string; type: string }[]) => {
      const form = new FormData();
      for (const p of photos) {
        // Native FormData takes { uri, name, type } file parts; the browser (Expo web) needs a Blob.
        if (Platform.OS === 'web') form.append('photos', await (await fetch(p.uri)).blob(), p.name);
        else form.append('photos', p as unknown as Blob);
      }
      return client.request(`/staff/${enc(staffId)}/face-templates`, { method: 'POST', form, schema: FaceEnrolResult, timeoutMs: 60_000 });
    },
    faceJob: (staffId: string, jobId: string) => client.request(`/staff/${enc(staffId)}/face-templates/jobs/${enc(jobId)}`, { schema: FaceJob }),

    /* Technician */
    listJobs: () => client.request('/technician/jobs', { schema: JobList }),
    getJob: (id: string) => client.request(`/technician/jobs/${enc(id)}`, { schema: Job }),
    /** R7 POST /recorders/test — live RTSP/ONVIF probe from the office (credentials are not stored). */
    dvrTest: (req: DvrTestRequest) =>
      client.request('/recorders/test', {
        method: 'POST',
        body: {
          site_id: req.site_id,
          vendor: VENDOR[req.brand],
          host: req.host,
          rtsp_port: req.port,
          channel: req.channel,
          credentials: { username: req.username, password: req.password },
        },
        schema: DvrTestResult,
        timeoutMs: 30_000,
        retries: 0,
      }),
    uploadSurveyPhoto: (siteId: string, file: FileRef, idempotencyKey: string) => {
      const form = new FormData();
      form.append('site_id', siteId);
      form.append('photo', file as unknown as Blob);
      return client.request('/site-surveys/photos', { method: 'POST', form, schema: UploadResult, idempotencyKey, timeoutMs: 60_000 });
    },
    /** POST /recorders with write-only credentials (the only place the DVR password is sent). */
    createRecorder: (s: SurveySubmission, password: string, idempotencyKey: string) =>
      client.request('/recorders', {
        method: 'POST',
        body: {
          site_id: s.site_id,
          name: `${s.dvr.model} (${s.dvr.host})`.slice(0, 120),
          vendor: VENDOR[s.dvr.brand],
          model: s.dvr.model,
          host: s.dvr.host,
          rtsp_port: s.dvr.port,
          channels: s.dvr.channels,
          credentials: { username: s.dvr.username, password },
        },
        schema: z.unknown(),
        idempotencyKey,
        timeoutMs: 30_000,
      }),
    /** POST /site-surveys (additionalProperties:false — only spec fields; details go in `checklist`). */
    submitSurvey: (s: SurveySubmission) =>
      client.request('/site-surveys', {
        method: 'POST',
        body: {
          site_id: s.site_id,
          status: 'submitted',
          upload_mbps: s.network.upload_mbps ?? undefined,
          photo_keys: s.photo_keys,
          ...(s.notes ? { notes: s.notes } : {}),
          checklist: {
            job_id: s.job_id,
            client_submission_id: s.client_submission_id,
            captured_at: s.captured_at,
            dvr: s.dvr,
            network: s.network,
            cameras: s.cameras,
            connector_installed: s.connector_installed,
          },
        },
        schema: SurveyAccepted,
        idempotencyKey: s.client_submission_id,
        timeoutMs: 30_000,
      }),
    speedTestUpload: (payload: string) =>
      client.request('/technician/speed-test', { method: 'POST', body: { payload }, schema: SpeedTestResult, timeoutMs: 60_000, retries: 0 }),
    connectorProvisioning: (jobId: string) =>
      client.request(`/technician/jobs/${enc(jobId)}/connector`, { schema: ConnectorProvisioning }),

    /* ---------------- v2 (ui-rebuild) operations ---------------- */
    dashboard: () => client.request('/dashboard', { schema: Dashboard }),
    alertTimeseries: (p: { from: string; to: string; bucket: 'hour' | 'day'; site_id?: string }) =>
      client.request('/analytics/alerts/timeseries', { schema: Timeseries, query: { ...p, group_by: 'severity' } }),
    listSites: () => client.request('/sites', { schema: SitePage, query: { limit: 100 } }),
    resolveAlert: (id: string, note?: string) => client.request(`/alerts/${enc(id)}/resolve`, { method: 'POST', body: note ? { note } : {}, schema: z.unknown() }),

    /* BL-06 incident threads */
    listThreads: (p: { status?: 'open' | 'acknowledged' | 'resolved'; site_id?: string } = {}) => client.request('/alert-threads', { schema: AlertThreadPage, query: { ...p, limit: 50 } }),
    getThread: (id: string) => client.request(`/alert-threads/${enc(id)}`, { schema: AlertThread }),
    ackThread: (id: string, idempotencyKey?: string) =>
      client.request(`/alert-threads/${enc(id)}/ack`, { method: 'POST', schema: z.unknown(), ...(idempotencyKey ? { idempotencyKey } : {}) }),
    alertDeliveries: (alertId: string) => client.request('/alert-deliveries', { schema: DeliveryPage, query: { alert_id: alertId, limit: 100 } }),
    escalationPolicies: (siteId?: string) => client.request('/escalation-policies', { schema: EscalationPolicyPage, query: { site_id: siteId } }),

    /* Live view, recorded playback, recordings index */
    startLive: (cameraId: string, p: { quality?: 'main' | 'sub'; mode?: 'auto' | 'hls' | 'webrtc' | 'mjpeg'; max_seconds?: number } = {}) =>
      client.request(`/cameras/${enc(cameraId)}/live-sessions`, { method: 'POST', body: { mode: p.mode ?? 'hls', quality: p.quality ?? 'sub', max_seconds: p.max_seconds ?? 300 }, schema: LiveSession, retries: 1, timeoutMs: 20_000 }),
    endLive: (cameraId: string, sessionId: string) =>
      client.request(`/cameras/${enc(cameraId)}/live-sessions/${enc(sessionId)}`, { method: 'DELETE', retries: 0 }),
    playback: (cameraId: string, p: { from: string; to: string; quality?: 'main' | 'sub' }) =>
      client.request(`/cameras/${enc(cameraId)}/playback`, { method: 'POST', body: { format: 'hls', quality: p.quality ?? 'sub', from: p.from, to: p.to }, schema: Playback, timeoutMs: 30_000 }),
    recordings: (cameraId: string, p: { from: string; to: string }) => client.request(`/cameras/${enc(cameraId)}/recordings`, { schema: Recordings, query: p }),
    reconnectCamera: (cameraId: string) => client.request(`/cameras/${enc(cameraId)}/reconnect`, { method: 'POST', schema: z.unknown() }),

    /* Events, appearance search, clips, evidence, live shares */
    getEvent: (id: string) => client.request(`/events/${enc(id)}`, { schema: EventRow }),
    searchEvents: (p: { q?: string; site_id?: string; camera_id?: string; severity?: string; from?: string; to?: string; rule_id?: string; cursor?: string | null }) =>
      client.request('/events', { schema: EventPage, query: { ...p, limit: 50 } }),
    appearanceSearch: (p: { kind: 'person' | 'vehicle'; event_id?: string; attributes?: Record<string, string>; site_id?: string; from?: string; to?: string }) =>
      client.request('/search/appearance', { method: 'POST', body: { ...p, limit: 24 }, schema: AppearanceResults, timeoutMs: 20_000 }),
    listClips: (p: { site_id?: string; camera_id?: string; status?: string; cursor?: string | null } = {}) => client.request('/clips', { schema: ClipPage, query: { ...p, limit: 50 } }),
    requestClip: (p: { camera_id: string; from: string; to: string; event_id?: string }) => client.request('/clips', { method: 'POST', body: { ...p, quality: 'main' }, schema: z.unknown() }),
    listEvidencePacks: () => client.request('/evidence-packs', { schema: EvidencePackPage, query: { limit: 50 } }),
    createEvidencePack: (p: { title: string; site_id: string; clip_ids: string[]; event_ids: string[]; reason: string; case_ref?: string; legal_hold?: boolean }) =>
      client.request('/evidence-packs', { method: 'POST', body: p, schema: EvidencePack, timeoutMs: 30_000 }),
    listLiveShares: () => client.request('/live-shares', { schema: LiveSharePage, query: { status: 'active' } }),
    createLiveShare: (p: { camera_ids: string[]; expires_minutes: number; label?: string; recipient_phone?: string }) =>
      client.request('/live-shares', { method: 'POST', body: p, schema: LiveShare }),
    revokeLiveShare: (id: string) => client.request(`/live-shares/${enc(id)}`, { method: 'DELETE', schema: z.unknown() }),

    /* BL-04 arming, late closing, holiday, snoozes */
    armState: (siteId: string) => client.request(`/sites/${enc(siteId)}/arm-state`, { schema: ArmState }),
    setArmState: (siteId: string, p: ArmRequest, idempotencyKey?: string) =>
      client.request(`/sites/${enc(siteId)}/arm-state`, { method: 'PUT', body: { source: 'mobile', ...p }, schema: ArmState, ...(idempotencyKey ? { idempotencyKey } : {}) }),
    listSchedules: (siteId?: string) => client.request('/schedules', { schema: SchedulePage, query: { site_id: siteId } }),
    patchSchedule: (id: string, p: Partial<Pick<Schedule, 'exceptions' | 'windows'>>) => client.request(`/schedules/${enc(id)}`, { method: 'PATCH', body: p, schema: z.unknown() }),
    listSnoozes: (p: { camera_id?: string } = {}) => client.request('/snoozes', { schema: SnoozePage, query: p }),
    createSnooze: (p: { scope: Snooze['scope']; camera_id?: string; rule_id?: string; minutes: number; alert_id?: string }, idempotencyKey?: string) =>
      client.request('/snoozes', { method: 'POST', body: { ...p, channel: 'mobile' }, schema: z.unknown(), ...(idempotencyKey ? { idempotencyKey } : {}) }),
    cancelSnooze: (id: string) => client.request(`/snoozes/${enc(id)}`, { method: 'DELETE' }),

    /* BL-07 opening/closing checklist */
    siteChecklists: (siteId: string) => client.request(`/sites/${enc(siteId)}/checklists`, { schema: ChecklistConfig }),
    checklistRuns: (p: { site_id?: string; kind?: 'opening' | 'closing'; from?: string } = {}) => client.request('/checklist-runs', { schema: ChecklistRunPage, query: p }),

    /* BL-01/02/20/21 health */
    listRecorders: (siteId?: string) => client.request('/recorders', { schema: RecorderPage, query: { site_id: siteId } }),
    recorderHealth: (recorderId: string) => client.request(`/recorders/${enc(recorderId)}/health`, { schema: RecorderHealth }),
    escrowStatus: (siteId?: string) => client.request('/escrow', { schema: EscrowStatus, query: { site_id: siteId } }),
    escrowObjects: (p: { site_id?: string; alert_id?: string } = {}) => client.request('/escrow/objects', { schema: EscrowObjectPage, query: { ...p, limit: 30 } }),
    cameraQuality: (siteId?: string) => client.request('/analytics/cameras/quality', { schema: CameraQuality, query: { site_id: siteId } }),
    siteBandwidth: (siteId: string) => client.request(`/sites/${enc(siteId)}/bandwidth`, { schema: Bandwidth }),

    /* BL-36 placement */
    scorePlacement: (p: { camera_id: string; pack: string; override_reason?: string }) => client.request('/placement-scores', { method: 'POST', body: p, schema: PlacementScore, timeoutMs: 30_000 }),

    /* BL-10 robbery mode / drills, BL-13 deterrence */
    emergencyConfig: () => client.request('/emergency/config', { schema: EmergencyConfig }),
    putEmergencyConfig: (p: Partial<EmergencyConfig>) => client.request('/emergency/config', { method: 'PUT', body: p, schema: EmergencyConfig }),
    listDrills: (siteId?: string) => client.request('/emergency/drills', { schema: DrillPage, query: { site_id: siteId } }),
    startDrill: (siteId: string) => client.request('/emergency/drills', { method: 'POST', body: { site_id: siteId, scheduled_at: new Date().toISOString() }, schema: Drill }),
    deterrenceMessages: (language?: string) => client.request('/deterrence/messages', { schema: DeterrenceMessagePage, query: { language } }),
    triggerDeterrence: (outputId: string, p: { message_id?: string; alert_id?: string; reason: string; duration_s?: number }) =>
      client.request(`/deterrence/outputs/${enc(outputId)}/trigger`, { method: 'POST', body: p, schema: DeterrenceTrigger }),

    /* Account */
    platformStatus: () => client.request('/status', { schema: PlatformStatus, retries: 0 }),
    inbox: (unread?: boolean) => client.request('/me/notifications', { schema: InboxPage, query: { unread: unread ? 'true' : undefined } }),
    markRead: (id: string) => client.request(`/me/notifications/${enc(id)}/read`, { method: 'POST', schema: z.unknown() }),
    mySessions: () => client.request('/me/sessions', { schema: SessionPage }),
    revokeSession: (id: string) => client.request(`/me/sessions/${enc(id)}`, { method: 'DELETE' }),

    /* Technician extras (requested contract additions) */
    partsCatalog: () => client.request('/inventory', { schema: PartList }),
    /**
     * Completes a field job. Jobs are site surveys (GET /technician/jobs/{id} is a view of site_surveys), so the
     * signed report is merged into the survey checklist and submitted with PATCH /site-surveys/{id}
     * (patch_site_survey) — the same shape the web technician console writes (parts, signature, completion).
     */
    completeJob: async (jobId: string, p: { parts: { sku: string; qty: number }[]; signature_svg: string; signed_by: string; checklist: Record<string, boolean>; notes?: string }, idempotencyKey: string) => {
      const cur = await client.request(`/site-surveys/${enc(jobId)}`, { schema: SurveyRow });
      const checklist = {
        ...(cur.checklist ?? {}),
        parts: p.parts.map((x) => ({ id: x.sku, serial: null, name: x.sku, qty: x.qty })),
        signature: { name: p.signed_by, signed_at: new Date().toISOString(), path: signaturePath(p.signature_svg) },
        completion: { items: p.checklist, completed_via: 'mobile' },
      };
      return client.request(`/site-surveys/${enc(jobId)}`, { method: 'PATCH', body: { status: 'submitted', checklist, ...(p.notes ? { notes: p.notes } : {}) }, schema: z.unknown(), idempotencyKey });
    },
  };
}

export type Api = ReturnType<typeof createApi>;
