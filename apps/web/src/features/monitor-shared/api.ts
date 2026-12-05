'use client';
/**
 * Query hooks for the monitor screens over the typed client. Keys start with the resource name so writes elsewhere
 * (use-alert-action, evidence builder, …) invalidate them by prefix.
 *
 * Detail-by-id reads (clips, evidence packs, incidents, vehicles) resolve from the list operations for now: the
 * GET /x/{id} mocks are blocked on a shared contract-test patch (see the area report). `byIdFromList` keeps the
 * call sites identical so switching to GET /x/{id} later is a one-line change per hook.
 */
import { useQuery, keepPreviousData } from '@tanstack/react-query';
import { ApiError, get, listAll, post } from '@/lib/api/client';
import type { BodyOf, QueryOf, ResponseOf } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';

export type Incident = NonNullable<ResponseOf<'/incidents', 'get'>['items']>[number];
export type TimelineEntry = NonNullable<ResponseOf<'/incident-timeline', 'get'>['items']>[number];
export type Clip = NonNullable<ResponseOf<'/clips', 'get'>['items']>[number];
export type Pack = NonNullable<ResponseOf<'/evidence-packs', 'get'>['items']>[number];
export type Vehicle = NonNullable<ResponseOf<'/vehicles-seen', 'get'>['items']>[number];
export type Attendance = NonNullable<ResponseOf<'/attendance', 'get'>['items']>[number];
export type ErpRecord = NonNullable<ResponseOf<'/erp-records', 'get'>['items']>[number];
export type GeneratedReport = NonNullable<ResponseOf<'/reports', 'get'>['items']>[number];
export type EventRow = NonNullable<ResponseOf<'/events', 'get'>['items']>[number];
export type AlertRow = NonNullable<ResponseOf<'/alerts', 'get'>['items']>[number];

const notFound = () => new ApiError({ type: 'about:blank', title: 'not_found', status: 404, detail: 'Not found' });

async function byIdFromList<X extends { id?: string | null }>(rows: Promise<X[]>, id: string): Promise<X> {
  const row = (await rows).find((r) => r.id === id);
  if (!row) throw notFound();
  return row;
}

// ---- incidents / case files --------------------------------------------------------------------------------
export const fetchCases = () => listAll((cursor) => get('/incidents', { query: { cursor, limit: 200 } }), 10).then((rows) => rows.filter((i) => i.kind === 'security_case'));
export function useCases() {
  return useQuery({ queryKey: ['incidents', 'cases'], queryFn: fetchCases, staleTime: 15_000 });
}
export function useCase(id: string) {
  return useQuery({ queryKey: ['incidents', 'case', id], queryFn: () => byIdFromList(listAll((cursor) => get('/incidents', { query: { cursor, limit: 200 } }), 10), id), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
}
export function useCaseTimeline(incidentId: string | undefined) {
  return useQuery({
    queryKey: ['incident-timeline', incidentId],
    enabled: Boolean(incidentId),
    queryFn: () => get('/incident-timeline', { query: { incident_id: incidentId, limit: 200 } }).then((p) => [...p.items].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))),
  });
}
export const addTimeline = (body: BodyOf<'/incident-timeline', 'post'>) => post('/incident-timeline', { body });

// ---- clips ---------------------------------------------------------------------------------------------------
export const fetchClips = (q: QueryOf<'/clips', 'get'> = {}) => listAll((cursor) => get('/clips', { query: { ...q, cursor, limit: 200 } }), 10);
export function useClips(q: QueryOf<'/clips', 'get'> = {}, enabled = true) {
  return useQuery({ queryKey: ['clips', q], queryFn: () => fetchClips(q), enabled, placeholderData: keepPreviousData, refetchInterval: (query) => ((query.state.data ?? []).some((c) => c.status === 'processing' || c.status === 'queued') ? 5000 : false) });
}
export function useClip(id: string) {
  return useQuery({ queryKey: ['clips', 'one', id], queryFn: () => byIdFromList(fetchClips(), id), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
}

// ---- evidence packs ------------------------------------------------------------------------------------------
export const fetchPacks = (q: QueryOf<'/evidence-packs', 'get'> = {}) => listAll((cursor) => get('/evidence-packs', { query: { ...q, cursor, limit: 200 } }), 10);
export function usePacks(enabled = true) {
  return useQuery({ queryKey: ['evidence-packs'], queryFn: () => fetchPacks(), enabled });
}
export function usePack(id: string) {
  return useQuery({ queryKey: ['evidence-packs', 'one', id], queryFn: () => byIdFromList(fetchPacks(), id), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
}

// ---- events / alerts -----------------------------------------------------------------------------------------
export function useEventList(q: QueryOf<'/events', 'get'>, enabled = true) {
  return useQuery({ queryKey: ['events', 'list', q], queryFn: () => listAll((cursor) => get('/events', { query: { ...q, cursor, limit: 200 } }), 5), enabled, placeholderData: keepPreviousData });
}
export function useAlertList(q: QueryOf<'/alerts', 'get'> = {}, enabled = true) {
  return useQuery({ queryKey: ['alerts', 'all', q], queryFn: () => listAll((cursor) => get('/alerts', { query: { ...q, cursor, limit: 200 } }), 5), enabled, placeholderData: keepPreviousData });
}

// ---- vehicles / ERP -----------------------------------------------------------------------------------------
export function useVehicles(q: QueryOf<'/vehicles-seen', 'get'> = {}, enabled = true) {
  return useQuery({ queryKey: ['vehicles-seen', q], queryFn: () => listAll((cursor) => get('/vehicles-seen', { query: { ...q, cursor, limit: 200 } }), 10), enabled, placeholderData: keepPreviousData });
}
export function useVehicle(id: string) {
  return useQuery({ queryKey: ['vehicles-seen', 'one', id], queryFn: () => byIdFromList(listAll((cursor) => get('/vehicles-seen', { query: { cursor, limit: 200 } }), 10), id), retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2 });
}
export function useErp(q: QueryOf<'/erp-records', 'get'> = {}, enabled = true) {
  const { can } = useMe();
  return useQuery({ queryKey: ['erp-records', q], queryFn: () => listAll((cursor) => get('/erp-records', { query: { ...q, cursor, limit: 200 } }), 5), enabled: enabled && (can('integrations:read') || can('vehicles:read') || can('reports:read')) });
}

// ---- attendance ----------------------------------------------------------------------------------------------
export function useAttendance(q: QueryOf<'/attendance', 'get'>) {
  return useQuery({ queryKey: ['attendance', q], queryFn: () => listAll((cursor) => get('/attendance', { query: { ...q, cursor, limit: 500 } }), 10), placeholderData: keepPreviousData });
}

// ---- generated reports ---------------------------------------------------------------------------------------
export function useGeneratedReports(enabled = true) {
  return useQuery({ queryKey: ['reports', 'generated'], queryFn: () => listAll((cursor) => get('/reports', { query: { cursor, limit: 100 } }), 5), enabled, refetchInterval: (query) => ((query.state.data ?? []).some((r) => r.status === 'running' || r.status === 'queued') ? 4000 : false) });
}
