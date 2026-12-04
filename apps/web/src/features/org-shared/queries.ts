'use client';
/**
 * TanStack Query hooks for the organisation area (users, roles, staff, billing, privacy, audit, support).
 * Query keys start with the resource name so other areas' invalidations reach them.
 */
import { useQuery } from '@tanstack/react-query';
import { api, get, listAll } from '@/lib/api/client';
import type { QueryOf, Schemas } from '@/lib/api/types';

const MIN = 60_000;

export type LegalHold = Schemas['LegalHolds'];
export type InvoiceLine = Schemas['InvoiceLines'];
export type TicketComment = Schemas['SupportTicketComments'];
export type Attendance = Schemas['Attendance'];

export const useMembers = (enabled = true) => useQuery({ queryKey: ['members'], queryFn: api.members, select: (p) => p.items, enabled, staleTime: MIN });
export const useRoles = (enabled = true) => useQuery({ queryKey: ['roles'], queryFn: api.roles, select: (p) => p.items, enabled, staleTime: MIN });
export const usePermissionCatalog = (enabled = true) => useQuery({ queryKey: ['permissions', 'catalog'], queryFn: api.permissionCatalog, select: (p) => p.items, enabled, staleTime: 30 * MIN });

export const useStaffList = (enabled = true) =>
  useQuery({ queryKey: ['staff', 'list'], queryFn: () => listAll((cursor) => api.staff({ ...(cursor ? { cursor } : {}) })), enabled, staleTime: MIN });
export const useStaffMember = (id: string) => useQuery({ queryKey: ['staff', id], queryFn: () => get('/staff/{id}', { params: { id } }), enabled: Boolean(id) });
export const useConsents = (staffId?: string, enabled = true) =>
  useQuery({
    queryKey: ['staff-consents', staffId ?? 'all'],
    queryFn: () => listAll((cursor) => api.staffConsents({ ...(staffId ? { staff_id: staffId } : {}), ...(cursor ? { cursor } : {}) })),
    enabled,
    staleTime: MIN,
  });
export const useAttendance = (q: QueryOf<'/attendance', 'get'>, enabled = true) =>
  useQuery({ queryKey: ['attendance', q], queryFn: () => get('/attendance', { query: q }), select: (p) => p.items, enabled, retry: false });

export const useSubscriptions = (enabled = true) => useQuery({ queryKey: ['subscriptions'], queryFn: api.subscriptions, select: (p) => p.items, enabled, staleTime: MIN });
export const usePlans = (enabled = true) => useQuery({ queryKey: ['plans'], queryFn: () => api.plans(), select: (p) => p.items, enabled, staleTime: 10 * MIN });
export const useInvoices = (enabled = true) =>
  useQuery({ queryKey: ['invoices', 'list'], queryFn: () => listAll((cursor) => api.invoices({ ...(cursor ? { cursor } : {}) })), enabled, staleTime: MIN });
export const useInvoice = (id: string) => useQuery({ queryKey: ['invoices', id], queryFn: () => get('/invoices/{id}', { params: { id } }), enabled: Boolean(id) });
export const useInvoiceLines = (invoiceId: string) =>
  useQuery({ queryKey: ['invoice-lines', invoiceId], queryFn: () => get('/invoice-lines', { query: { invoice_id: invoiceId, limit: 200 } }), select: (p) => p.items, enabled: Boolean(invoiceId) });
export const usePayments = (q: QueryOf<'/payments', 'get'> = {}, enabled = true) =>
  useQuery({ queryKey: ['payments', q], queryFn: () => get('/payments', { query: { limit: 100, ...q } }), select: (p) => p.items, enabled, staleTime: MIN });
export const useRetention = (tenantId: string | null, enabled = true) =>
  useQuery({ queryKey: ['retention', tenantId], queryFn: () => api.retention(tenantId ?? ''), enabled: enabled && Boolean(tenantId) });
export const useTenant = (tenantId: string | null, enabled = true) =>
  useQuery({ queryKey: ['tenants', tenantId], queryFn: () => api.admin.tenant(tenantId ?? ''), enabled: enabled && Boolean(tenantId), retry: false, staleTime: MIN });

export const useDataRequests = (enabled = true) =>
  useQuery({ queryKey: ['data-requests', 'list'], queryFn: () => listAll((cursor) => api.dataRequests({ ...(cursor ? { cursor } : {}) })), enabled, staleTime: MIN, refetchInterval: 5 * MIN });
export const useDataRequest = (id: string) => useQuery({ queryKey: ['data-requests', id], queryFn: () => get('/data-requests/{id}', { params: { id } }), enabled: Boolean(id) });

export const useLegalHolds = (enabled = true) =>
  useQuery({ queryKey: ['legal-holds', 'list'], queryFn: () => listAll((cursor) => get('/legal-holds', { query: { limit: 100, ...(cursor ? { cursor } : {}) } })), enabled, staleTime: MIN });
export const useLegalHold = (id: string) => useQuery({ queryKey: ['legal-holds', id], queryFn: () => get('/legal-holds/{id}', { params: { id } }), enabled: Boolean(id) });

export const useTickets = (enabled = true) =>
  useQuery({ queryKey: ['support-tickets', 'list'], queryFn: () => listAll((cursor) => get('/support-tickets', { query: { limit: 100, ...(cursor ? { cursor } : {}) } })), enabled, staleTime: MIN, refetchInterval: 2 * MIN });
export const useTicket = (id: string) => useQuery({ queryKey: ['support-tickets', id], queryFn: () => get('/support-tickets/{id}', { params: { id } }), enabled: Boolean(id), refetchInterval: MIN });
export const useTicketComments = (ticketId: string) =>
  useQuery({ queryKey: ['support-ticket-comments', ticketId], queryFn: () => get('/support-ticket-comments', { query: { ticket_id: ticketId, limit: 200 } }), select: (p) => p.items, enabled: Boolean(ticketId), refetchInterval: MIN });

export const useAuditEntry = (id: string) => useQuery({ queryKey: ['audit-logs', id], queryFn: () => get('/audit-logs/{id}', { params: { id } }), enabled: Boolean(id) });
