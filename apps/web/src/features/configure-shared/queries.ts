'use client';
/**
 * TanStack Query hooks for the configure area. Keys start with the resource name (`['sites', …]`,
 * `['cameras', …]`) so invalidations from other areas keep working. Contract-first operations answer 501 on
 * the real gateway until the backend lands; screens render them through `ErrorState` (never a crash).
 */
import { useQuery } from '@tanstack/react-query';
import { get, listAll } from '@/lib/api/client';
import { useHydrationSafe } from '@/lib/api/hydration-safe';
import type { QueryOf, ResponseOf } from '@/lib/api/types';

const MIN = 60_000;
const LIST = 200;

export type RecorderHealth = ResponseOf<'/recorders/{id}/health', 'get'>;
export type CameraQuality = ResponseOf<'/analytics/cameras/quality', 'get'>;
export type CameraUptime = ResponseOf<'/analytics/cameras/uptime', 'get'>;
export type Bandwidth = ResponseOf<'/sites/{id}/bandwidth', 'get'>;
export type EscrowStatus = ResponseOf<'/escrow', 'get'>['items'][number];
export type EscrowConfig = ResponseOf<'/sites/{id}/escrow-config', 'get'>;
export type Checklists = ResponseOf<'/sites/{id}/checklists', 'get'>;
export type PatrolConfig = ResponseOf<'/sites/{id}/patrol-config', 'get'>;
export type PlacementScore = ResponseOf<'/sites/{id}/placement-scores', 'get'>['items'][number];
export type PrivacyMasks = ResponseOf<'/cameras/{id}/privacy-masks', 'get'>;
export type Snooze = ResponseOf<'/snoozes', 'get'>['items'][number];
export type Suppression = ResponseOf<'/suppressions', 'get'>['items'][number];
export type DeterrenceOutput = ResponseOf<'/deterrence/outputs', 'get'>['items'][number];
export type DeterrenceMessage = ResponseOf<'/deterrence/messages', 'get'>['items'][number];
export type EmergencyConfig = ResponseOf<'/emergency/config', 'get'>;
export type Drill = ResponseOf<'/emergency/drills', 'get'>['items'][number];
export type ExceptionRules = ResponseOf<'/billing-exception-rules', 'get'>;
export type PackingStations = ResponseOf<'/packing-stations', 'get'>;
export type EdgeBox = ResponseOf<'/edge-boxes', 'get'>['items'][number];
export type SiteConnector = ResponseOf<'/site-connectors', 'get'>['items'][number];
export type CompiledRule = ResponseOf<'/rules/compile', 'post'>;
export type RuleTestJob = ResponseOf<'/rules/test/{job_id}', 'get'>;
export type Recordings = ResponseOf<'/cameras/{id}/recordings', 'get'>;

const byId = (id: string) => ({ params: { id } });
/**
 * Detail reads first look in the (small, tenant-scoped) list the screens already cache and only fall back to the
 * item operation when the row is not on the first page, so a deep link still works for large tenants.
 */
async function fromList<T extends { id?: string | null }>(list: () => Promise<{ items: T[] }>, one: () => Promise<T>, id: string): Promise<T> {
  const hit = (await list()).items.find((x) => x.id === id);
  return hit ?? one();
}

// ---- sites --------------------------------------------------------------------------------------
// Same keys as the shell's useSites/useCameras (lib/api/hooks), so these are hydration-safe too.
export const useSiteList = () => useHydrationSafe(useQuery({ queryKey: ['sites'], queryFn: () => get('/sites', { query: { limit: LIST } }), select: (p) => p.items, staleTime: MIN }));
export const useSite = (id: string) => useQuery({ queryKey: ['sites', id], queryFn: () => get('/sites/{id}', byId(id)), enabled: !!id });
export const useSiteHealth = (id: string, enabled = true) => useQuery({ queryKey: ['sites', id, 'health'], queryFn: () => get('/sites/{id}/health', byId(id)), enabled: enabled && !!id, refetchInterval: MIN });
export const useSiteConnectors = (siteId?: string, enabled = true) =>
  useQuery({ queryKey: ['site-connectors', siteId ?? ''], queryFn: () => get('/site-connectors', { query: siteId ? { site_id: siteId, limit: LIST } : { limit: LIST } }), select: (p) => p.items, enabled });
export const useMaintenance = (siteId?: string, enabled = true) =>
  useQuery({ queryKey: ['maintenance-windows', siteId ?? ''], queryFn: () => get('/maintenance-windows', { query: siteId ? { site_id: siteId } : {} }), select: (p) => p.items, enabled, staleTime: MIN });
export const useBandwidth = (id: string, enabled = true) => useQuery({ queryKey: ['sites', id, 'bandwidth'], queryFn: () => get('/sites/{id}/bandwidth', byId(id)), enabled: enabled && !!id, refetchInterval: MIN });
export const useEscrow = (siteId?: string, enabled = true) => useQuery({ queryKey: ['escrow', siteId ?? ''], queryFn: () => get('/escrow', { query: siteId ? { site_id: siteId } : {} }), select: (r) => r.items, enabled });
export const useEscrowConfig = (id: string) => useQuery({ queryKey: ['sites', id, 'escrow-config'], queryFn: () => get('/sites/{id}/escrow-config', byId(id)), enabled: !!id });
export const useChecklists = (id: string) => useQuery({ queryKey: ['sites', id, 'checklists'], queryFn: () => get('/sites/{id}/checklists', byId(id)), enabled: !!id });
export const usePatrol = (id: string) => useQuery({ queryKey: ['sites', id, 'patrol-config'], queryFn: () => get('/sites/{id}/patrol-config', byId(id)), enabled: !!id });
export const usePlacement = (id: string, enabled = true) => useQuery({ queryKey: ['sites', id, 'placement-scores'], queryFn: () => get('/sites/{id}/placement-scores', byId(id)), select: (r) => r.items, enabled: enabled && !!id });

// ---- recorders & cameras ------------------------------------------------------------------------
export const useRecorders = (siteId?: string) =>
  useQuery({ queryKey: ['recorders', siteId ?? ''], queryFn: () => get('/recorders', { query: siteId ? { site_id: siteId, limit: LIST } : { limit: LIST } }), select: (p) => p.items, refetchInterval: MIN });
export const useRecorder = (id: string) => useQuery({ queryKey: ['recorders', 'one', id], queryFn: () => fromList(() => get('/recorders', { query: { limit: LIST } }), () => get('/recorders/{id}', byId(id)), id), enabled: !!id });
export const useRecorderHealth = (id: string, enabled = true) => useQuery({ queryKey: ['recorders', 'one', id, 'health'], queryFn: () => get('/recorders/{id}/health', byId(id)), enabled: enabled && !!id, refetchInterval: 2 * MIN });
export const useCameraList = (siteId?: string) =>
  useHydrationSafe(useQuery({ queryKey: ['cameras', { site: siteId ?? '' }], queryFn: () => get('/cameras', { query: siteId ? { site_id: siteId, limit: LIST } : { limit: LIST } }), select: (p) => p.items, staleTime: 30_000 }));
export const useCamera = (id: string) => useQuery({ queryKey: ['cameras', 'one', id], queryFn: () => get('/cameras/{id}', byId(id)), enabled: !!id });
export const useCameraHealth = (siteId?: string) =>
  useQuery({ queryKey: ['camera-health', siteId ?? ''], queryFn: () => get('/camera-health', { query: siteId ? { site_id: siteId, limit: LIST } : { limit: LIST } }), select: (p) => p.items, refetchInterval: 30_000 });
export const useSnapshot = (id: string, enabled = true) =>
  useQuery({ queryKey: ['cameras', 'one', id, 'snapshot'], queryFn: () => get('/cameras/{id}/snapshot', { params: { id }, query: { quality: 'sub' } }), enabled: enabled && !!id, staleTime: 60_000, retry: false });
export const useQuality = (siteId?: string, enabled = true) => useQuery({ queryKey: ['analytics', 'cameras', 'quality', siteId ?? ''], queryFn: () => get('/analytics/cameras/quality', { query: siteId ? { site_id: siteId } : {} }), enabled, staleTime: 5 * MIN });
export const useUptime = (q: QueryOf<'/analytics/cameras/uptime', 'get'>, enabled = true) => useQuery({ queryKey: ['analytics', 'cameras', 'uptime', q], queryFn: () => get('/analytics/cameras/uptime', { query: q }), enabled, staleTime: 5 * MIN });
export const useSnoozes = (q: QueryOf<'/snoozes', 'get'> = {}, enabled = true) => useQuery({ queryKey: ['snoozes', q], queryFn: () => get('/snoozes', { query: q }), select: (r) => r.items, enabled, refetchInterval: MIN });
export const useSuppressions = (q: QueryOf<'/suppressions', 'get'> = {}) => useQuery({ queryKey: ['suppressions', q], queryFn: () => get('/suppressions', { query: q }), select: (r) => r.items });
export const usePrivacyMasks = (id: string) => useQuery({ queryKey: ['cameras', 'one', id, 'privacy-masks'], queryFn: () => get('/cameras/{id}/privacy-masks', byId(id)), enabled: !!id });
export const useRecordings = (id: string, from: string, to: string, enabled = true) =>
  useQuery({ queryKey: ['cameras', 'one', id, 'recordings', from, to], queryFn: () => get('/cameras/{id}/recordings', { params: { id }, query: { from, to } }), enabled: enabled && !!id, staleTime: MIN });

// ---- zones, rules, versions ---------------------------------------------------------------------
export const useZones = (q: QueryOf<'/zones', 'get'>, enabled = true) => useQuery({ queryKey: ['zones', q], queryFn: () => listAll((cursor) => get('/zones', { query: { limit: LIST, ...q, ...(cursor ? { cursor } : {}) } })), enabled });
export const useConfigVersions = (q: QueryOf<'/config-versions', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['config-versions', q], queryFn: () => get('/config-versions', { query: { limit: 50, ...q } }), select: (p) => p.items, enabled });
export const useRuleDefinitions = () => useQuery({ queryKey: ['rule-definitions'], queryFn: () => listAll((cursor) => get('/rule-definitions', { query: { limit: LIST, ...(cursor ? { cursor } : {}) } })), staleTime: 10 * MIN });
export const useRuleConfigs = (q: QueryOf<'/rule-configs', 'get'> = {}) => useQuery({ queryKey: ['rule-configs', q], queryFn: () => listAll((cursor) => get('/rule-configs', { query: { limit: LIST, ...q, ...(cursor ? { cursor } : {}) } })) });
export const useRuleConfig = (id: string) => useQuery({ queryKey: ['rule-configs', 'one', id], queryFn: () => get('/rule-configs/{id}', byId(id)), enabled: !!id });
export const useRuleDefinition = (id: string) => useQuery({ queryKey: ['rule-definitions', id], queryFn: () => get('/rule-definitions/{id}', byId(id)), enabled: !!id, staleTime: 10 * MIN });

// ---- schedules & notifications ------------------------------------------------------------------
export const useSchedules = (siteId?: string) => useQuery({ queryKey: ['schedules', siteId ?? ''], queryFn: () => get('/schedules', { query: siteId ? { site_id: siteId, limit: LIST } : { limit: LIST } }), select: (p) => p.items });
export const useSchedule = (id: string) => useQuery({ queryKey: ['schedules', 'one', id], queryFn: () => fromList(() => get('/schedules', { query: { limit: LIST } }), () => get('/schedules/{id}', byId(id)), id), enabled: !!id });
export const useEscalationPolicies = () => useQuery({ queryKey: ['escalation-policies'], queryFn: () => get('/escalation-policies', { query: { limit: LIST } }), select: (p) => p.items });
export const useEscalationPolicy = (id: string) => useQuery({ queryKey: ['escalation-policies', id], queryFn: () => fromList(() => get('/escalation-policies', { query: { limit: LIST } }), () => get('/escalation-policies/{id}', byId(id)), id), enabled: !!id });
export const useMembers = (enabled = true) => useQuery({ queryKey: ['members'], queryFn: () => get('/members'), select: (r) => r.items, staleTime: 5 * MIN, enabled });
export const useNotificationPolicies = (q: QueryOf<'/notification-policies', 'get'> = {}) =>
  useQuery({ queryKey: ['notification-policies', q], queryFn: () => get('/notification-policies', { query: { limit: LIST, ...q } }), select: (p) => p.items });
export const useNotificationSettings = () => useQuery({ queryKey: ['notification-settings'], queryFn: () => get('/notification-settings') });
export const useDeliveries = (q: QueryOf<'/alert-deliveries', 'get'> = {}, enabled = true) =>
  useQuery({ queryKey: ['alert-deliveries', q], queryFn: () => get('/alert-deliveries', { query: { limit: LIST, ...q } }), select: (p) => p.items, enabled });

// ---- integrations -------------------------------------------------------------------------------
export const useIntegrations = (kind?: string) => useQuery({ queryKey: ['integrations', kind ?? ''], queryFn: () => get('/integrations', { query: kind ? { kind, limit: LIST } : { limit: LIST } }), select: (p) => p.items });
export const useIntegration = (id: string) => useQuery({ queryKey: ['integrations', 'one', id], queryFn: () => fromList(() => get('/integrations', { query: { limit: LIST } }), () => get('/integrations/{id}', byId(id)), id), enabled: !!id });
export const useIntegrationRuns = (q: QueryOf<'/integration-runs', 'get'> = {}, enabled = true) =>
  useQuery({ queryKey: ['integration-runs', q], queryFn: () => get('/integration-runs', { query: { limit: LIST, ...q } }), select: (p) => p.items, enabled, refetchInterval: MIN });
export const useIntegrationRun = (id: string) => useQuery({ queryKey: ['integration-runs', 'one', id], queryFn: () => fromList(() => get('/integration-runs', { query: { limit: LIST } }), () => get('/integration-runs/{id}', byId(id)), id), enabled: !!id });
export const useApiKeys = () => useQuery({ queryKey: ['api-keys'], queryFn: () => get('/api-keys', { query: { limit: LIST } }), select: (p) => p.items });
export const usePermissionCatalog = () => useQuery({ queryKey: ['permissions'], queryFn: () => get('/permissions'), select: (r) => r.items, staleTime: 30 * MIN });
export const useExceptionRules = () => useQuery({ queryKey: ['billing-exception-rules'], queryFn: () => get('/billing-exception-rules') });

// ---- devices & emergency ------------------------------------------------------------------------
export const useDeterrenceOutputs = (siteId?: string) => useQuery({ queryKey: ['deterrence', 'outputs', siteId ?? ''], queryFn: () => get('/deterrence/outputs', { query: siteId ? { site_id: siteId } : {} }), select: (r) => r.items });
export const useDeterrenceMessages = () => useQuery({ queryKey: ['deterrence', 'messages'], queryFn: () => get('/deterrence/messages'), select: (r) => r.items, staleTime: 10 * MIN });
export const usePackingStations = () => useQuery({ queryKey: ['packing-stations'], queryFn: () => get('/packing-stations') });
export const useEdgeBoxes = () => useQuery({ queryKey: ['edge-boxes'], queryFn: () => get('/edge-boxes'), select: (r) => r.items, refetchInterval: MIN });
// The shell's emergency banner fills the same cache before the page hydrates (see hydration-safe.ts).
export const useEmergencies = () => useHydrationSafe(useQuery({ queryKey: ['emergency', 'active'], queryFn: () => get('/emergency'), select: (r) => r.items, refetchInterval: 15_000 }));
export const useEmergencyHistory = () => useQuery({ queryKey: ['emergency', 'history'], queryFn: () => get('/emergency', { query: { include_ended: 'true' } }), select: (r) => r.items });
export const useEmergencyConfig = () => useQuery({ queryKey: ['emergency', 'config'], queryFn: () => get('/emergency/config') });
export const useDrills = () => useQuery({ queryKey: ['emergency', 'drills'], queryFn: () => get('/emergency/drills'), select: (r) => r.items });
