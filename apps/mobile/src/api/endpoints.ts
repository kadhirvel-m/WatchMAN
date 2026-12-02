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

const enc = encodeURIComponent;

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
    listAlerts: (p: { cursor?: string | null; limit?: number; status?: 'open' | 'all'; site_id?: string } = {}) =>
      client.request('/alerts', {
        schema: AlertPage,
        query: { cursor: p.cursor, limit: p.limit ?? 30, status: p.status === 'open' ? 'open' : undefined, site_id: p.site_id },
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
    triggerPanic: (siteId: string, idempotencyKey: string) =>
      client.request('/emergency', {
        method: 'POST',
        body: { action: 'panic', scope: 'site', site_id: siteId, reason: 'SOS from WatchMAN mobile app', duration_minutes: 30 } satisfies EmergencyRequest,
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
  };
}

export type Api = ReturnType<typeof createApi>;
