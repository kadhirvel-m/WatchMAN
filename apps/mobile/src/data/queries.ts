/**
 * Server state (TanStack Query). One place for query keys so offline persistence
 * (PERSISTED_ROOTS), invalidation and tests agree. All fetches go through the typed
 * client in @/api (mock mode uses the in-process fake gateway).
 */
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { getApi, type Api } from '@/api';
import type { AlertFilter } from '@/api/endpoints';
import { useAuth } from '@/auth/AuthProvider';
import { useSettings } from '@/settings/store';

export const api = (): Api => getApi();

export const qk = {
  dashboard: ['dashboard'] as const,
  timeseries: (range: string, site?: string) => ['timeseries', range, site ?? 'all'] as const,
  alerts: (f: AlertFilter) => ['alerts', f] as const,
  alert: (id: string) => ['alert', id] as const,
  event: (id: string) => ['event', id] as const,
  deliveries: (id: string) => ['deliveries', id] as const,
  policies: ['policies'] as const,
  threads: ['threads'] as const,
  thread: (id: string) => ['thread', id] as const,
  cameras: (site?: string) => ['cameras', site ?? 'all'] as const,
  sites: ['sites'] as const,
  siteHealth: (id: string) => ['siteHealth', id] as const,
  recorders: (site?: string) => ['recorders', site ?? 'all'] as const,
  recorderHealth: (id: string) => ['recorderHealth', id] as const,
  escrow: ['escrow'] as const,
  escrowObjects: (site?: string) => ['escrowObjects', site ?? 'all'] as const,
  quality: ['quality'] as const,
  bandwidth: (id: string) => ['bandwidth', id] as const,
  arm: (id: string) => ['arm', id] as const,
  schedules: (site?: string) => ['schedules', site ?? 'all'] as const,
  snoozes: ['snoozes'] as const,
  checklist: (id: string) => ['checklist', id] as const,
  checklistRuns: (id: string) => ['checklistRuns', id] as const,
  clips: (cam?: string) => ['clips', cam ?? 'all'] as const,
  evidence: ['evidence'] as const,
  shares: ['shares'] as const,
  inbox: ['inbox'] as const,
  sessions: ['sessions'] as const,
  status: ['status'] as const,
  emergencies: ['emergencies'] as const,
  emergencyConfig: ['emergencyConfig'] as const,
  drills: ['drills'] as const,
  deterrence: ['deterrence'] as const,
  summary: (site?: string) => ['summary', site ?? 'all'] as const,
  prefs: ['prefs'] as const,
  jobs: ['jobs'] as const,
  job: (id: string) => ['job', id] as const,
  parts: ['parts'] as const,
  recordings: (cam: string, from: string) => ['recordings', cam, from] as const,
  search: (q: string, f: object) => ['search', q, f] as const,
};

/** Active site (persisted per device), defaulting to the user's first site. */
export function useActiveSite() {
  const { me } = useAuth();
  const id = useSettings((s) => s.activeSiteId);
  const set = useSettings((s) => s.setActiveSiteId);
  const sites = useMemo(() => me?.sites ?? [], [me?.sites]);
  const site = sites.find((s) => s.site_id === id) ?? sites[0] ?? null;
  return { site, sites, setSite: set };
}

export const useDashboard = () => useQuery({ queryKey: qk.dashboard, queryFn: () => api().dashboard(), refetchInterval: 30_000 });
export function useTimeseries(range: '24h' | '7d' | '30d', siteId?: string) {
  return useQuery({
    queryKey: qk.timeseries(range, siteId),
    queryFn: () => {
      const now = Date.now();
      const hours = range === '24h' ? 24 : range === '7d' ? 24 * 7 : 24 * 30;
      const from = new Date(Math.floor((now - hours * 3_600_000) / 3_600_000) * 3_600_000).toISOString();
      return api().alertTimeseries({ from, to: new Date(now).toISOString(), bucket: range === '24h' ? 'hour' : 'day', ...(siteId ? { site_id: siteId } : {}) });
    },
    placeholderData: keepPreviousData,
  });
}
export const useAlerts = (f: AlertFilter = {}) => useQuery({ queryKey: qk.alerts(f), queryFn: () => api().listAlerts(f), refetchInterval: 60_000 });
export const useAlert = (id: string) => useQuery({ queryKey: qk.alert(id), queryFn: () => api().getAlert(id), enabled: !!id });
export const useEvent = (id: string | null | undefined) => useQuery({ queryKey: qk.event(id ?? ''), queryFn: () => api().getEvent(id!), enabled: !!id });
export const useDeliveries = (id: string) => useQuery({ queryKey: qk.deliveries(id), queryFn: () => api().alertDeliveries(id), refetchInterval: 15_000 });
export const usePolicies = () => useQuery({ queryKey: qk.policies, queryFn: () => api().escalationPolicies(), staleTime: 300_000 });
export const useThreads = () => useQuery({ queryKey: qk.threads, queryFn: () => api().listThreads() });
export const useThread = (id: string) => useQuery({ queryKey: qk.thread(id), queryFn: () => api().getThread(id) });
export const useCameras = (siteId?: string) => useQuery({ queryKey: qk.cameras(siteId), queryFn: () => api().listCameras(siteId), refetchInterval: 60_000 });
export const useSites = () => useQuery({ queryKey: qk.sites, queryFn: () => api().listSites(), staleTime: 300_000 });
export const useSiteHealth = (id: string) => useQuery({ queryKey: qk.siteHealth(id), queryFn: () => api().siteHealth(id), enabled: !!id });
export const useRecorders = (siteId?: string) => useQuery({ queryKey: qk.recorders(siteId), queryFn: () => api().listRecorders(siteId) });
export const useRecorderHealth = (id: string | undefined) => useQuery({ queryKey: qk.recorderHealth(id ?? ''), queryFn: () => api().recorderHealth(id!), enabled: !!id });
export const useEscrow = () => useQuery({ queryKey: qk.escrow, queryFn: () => api().escrowStatus() });
export const useEscrowObjects = (siteId?: string) => useQuery({ queryKey: qk.escrowObjects(siteId), queryFn: () => api().escrowObjects(siteId ? { site_id: siteId } : {}) });
export const useQuality = () => useQuery({ queryKey: qk.quality, queryFn: () => api().cameraQuality() });
export const useBandwidth = (id: string) => useQuery({ queryKey: qk.bandwidth(id), queryFn: () => api().siteBandwidth(id), enabled: !!id });
export const useArmState = (id: string | undefined) => useQuery({ queryKey: qk.arm(id ?? ''), queryFn: () => api().armState(id!), enabled: !!id });
export const useSchedules = (siteId?: string) => useQuery({ queryKey: qk.schedules(siteId), queryFn: () => api().listSchedules(siteId) });
export const useSnoozes = () => useQuery({ queryKey: qk.snoozes, queryFn: () => api().listSnoozes() });
export const useChecklistConfig = (id: string | undefined) => useQuery({ queryKey: qk.checklist(id ?? ''), queryFn: () => api().siteChecklists(id!), enabled: !!id });
export const useChecklistRuns = (id: string | undefined) => useQuery({ queryKey: qk.checklistRuns(id ?? ''), queryFn: () => api().checklistRuns({ site_id: id! }), enabled: !!id });
export const useClips = (cameraId?: string) => useQuery({ queryKey: qk.clips(cameraId), queryFn: () => api().listClips(cameraId ? { camera_id: cameraId } : {}) });
export const useEvidencePacks = () => useQuery({ queryKey: qk.evidence, queryFn: () => api().listEvidencePacks() });
export const useLiveShares = () => useQuery({ queryKey: qk.shares, queryFn: () => api().listLiveShares() });
export const useInbox = () => useQuery({ queryKey: qk.inbox, queryFn: () => api().inbox(), refetchInterval: 60_000 });
export const useSessions = () => useQuery({ queryKey: qk.sessions, queryFn: () => api().mySessions() });
export const usePlatformStatus = (enabled = true) => useQuery({ queryKey: qk.status, queryFn: () => api().platformStatus(), refetchInterval: 300_000, retry: false, enabled });
export const useEmergencies = (enabled = true) => useQuery({ queryKey: qk.emergencies, queryFn: () => api().emergencyList(), refetchInterval: 30_000, enabled });
export const useEmergencyConfig = () => useQuery({ queryKey: qk.emergencyConfig, queryFn: () => api().emergencyConfig() });
export const useDrills = () => useQuery({ queryKey: qk.drills, queryFn: () => api().listDrills() });
export const useDeterrenceMessages = () => useQuery({ queryKey: qk.deterrence, queryFn: () => api().deterrenceMessages(), staleTime: 600_000 });
export const useSummary = (siteId?: string) => useQuery({ queryKey: qk.summary(siteId), queryFn: () => api().dailySummary(siteId ? { site_id: siteId } : {}) });
export const usePrefs = () => useQuery({ queryKey: qk.prefs, queryFn: () => api().getNotificationPrefs() });
export const useJobs = () => useQuery({ queryKey: qk.jobs, queryFn: () => api().listJobs() });
export const useJob = (id: string) => useQuery({ queryKey: qk.job(id), queryFn: () => api().getJob(id) });
export const useParts = () => useQuery({ queryKey: qk.parts, queryFn: () => api().partsCatalog(), staleTime: 3_600_000 });
export const useRecordings = (cameraId: string, from: string, to: string) =>
  useQuery({ queryKey: qk.recordings(cameraId, from), queryFn: () => api().recordings(cameraId, { from, to }), placeholderData: keepPreviousData });

export function useInvalidate() {
  const qc = useQueryClient();
  return (...roots: string[]) => Promise.all(roots.map((r) => qc.invalidateQueries({ queryKey: [r] })));
}
