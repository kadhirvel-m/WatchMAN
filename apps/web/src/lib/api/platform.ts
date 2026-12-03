'use client';
/**
 * Typed hooks for the UI v2 contract additions (docs/ui-rebuild/SCREENS.md, "Contract additions"). They call
 * the typed helpers of ./client directly; in real mode the gateway answers 501 until the backend lands, so
 * screens must treat `ApiError.status === 501` like an unavailable dependency (ErrorState with retry).
 */
import { useMutation, useQuery } from '@tanstack/react-query';
import { del, get, post } from './client';
import type { BodyOf, QueryOf, ResponseOf } from './types';

export type AlertTimeseries = ResponseOf<'/analytics/alerts/timeseries', 'get'>;
export type AlertHeatmap = ResponseOf<'/analytics/alerts/heatmap', 'get'>;
export type Footfall = ResponseOf<'/analytics/footfall', 'get'>;
export type ResponseTimes = ResponseOf<'/analytics/response-times', 'get'>;
export type CameraUptime = ResponseOf<'/analytics/cameras/uptime', 'get'>;
export type LiveSession = ResponseOf<'/cameras/{id}/live-sessions', 'post'>;
export type Recordings = ResponseOf<'/cameras/{id}/recordings', 'get'>;
export type Playback = ResponseOf<'/cameras/{id}/playback', 'post'>;
export type RuleTestResult = ResponseOf<'/rules/test/{job_id}', 'get'>;

const MINUTE = 60_000;

export const useAlertTimeseries = (query: QueryOf<'/analytics/alerts/timeseries', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['analytics', 'alerts', 'timeseries', query], queryFn: () => get('/analytics/alerts/timeseries', { query }), enabled, staleTime: MINUTE, refetchInterval: 2 * MINUTE });

export const useAlertHeatmap = (query: QueryOf<'/analytics/alerts/heatmap', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['analytics', 'alerts', 'heatmap', query], queryFn: () => get('/analytics/alerts/heatmap', { query }), enabled, staleTime: 5 * MINUTE });

export const useFootfall = (query: QueryOf<'/analytics/footfall', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['analytics', 'footfall', query], queryFn: () => get('/analytics/footfall', { query }), enabled, staleTime: 5 * MINUTE });

export const useResponseTimes = (query: QueryOf<'/analytics/response-times', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['analytics', 'response-times', query], queryFn: () => get('/analytics/response-times', { query }), enabled, staleTime: 5 * MINUTE });

export const useCameraUptime = (query: QueryOf<'/analytics/cameras/uptime', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['analytics', 'cameras', 'uptime', query], queryFn: () => get('/analytics/cameras/uptime', { query }), enabled, staleTime: 5 * MINUTE });

export const useRecordings = (cameraId: string, query: QueryOf<'/cameras/{id}/recordings', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['cameras', cameraId, 'recordings', query], queryFn: () => get('/cameras/{id}/recordings', { params: { id: cameraId }, query }), enabled: enabled && !!cameraId, staleTime: MINUTE });

/** Starts a live session; the caller renews it before `expires_at` and ends it on unmount (`endLiveSession`). */
export const useStartLiveSession = () =>
  useMutation({ mutationFn: ({ cameraId, body }: { cameraId: string; body?: BodyOf<'/cameras/{id}/live-sessions', 'post'> }) => post('/cameras/{id}/live-sessions', { params: { id: cameraId }, body: body ?? {} }) });

export const endLiveSession = (cameraId: string, sessionId: string) => del('/cameras/{id}/live-sessions/{session_id}', { params: { id: cameraId, session_id: sessionId } });

export const usePlayback = () =>
  useMutation({ mutationFn: ({ cameraId, body }: { cameraId: string; body: BodyOf<'/cameras/{id}/playback', 'post'> }) => post('/cameras/{id}/playback', { params: { id: cameraId }, body }) });

export const useStartRuleTest = () => useMutation({ mutationFn: (body: BodyOf<'/rules/test', 'post'>) => post('/rules/test', { body }) });

/** Polls a rule test job every second until it succeeds or fails. */
export const useRuleTest = (jobId: string | null) =>
  useQuery({
    queryKey: ['rules', 'test', jobId],
    queryFn: () => get('/rules/test/{job_id}', { params: { job_id: jobId ?? '' } }),
    enabled: !!jobId,
    refetchInterval: (q) => (q.state.data && (q.state.data.status === 'succeeded' || q.state.data.status === 'failed') ? false : 1000),
  });
