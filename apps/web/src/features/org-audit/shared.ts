import { asRecord } from '@/lib/api/json';
import type { Schemas } from '@/lib/api/types';

export type AuditEntry = Schemas['AuditLogs'];

/** Resource types a tenant sees in its log, in the order the filter offers them. */
export const RESOURCE_TYPES = [
  'alerts', 'cameras', 'clips', 'zones', 'rule_configs', 'sites', 'emergency_states', 'incidents', 'evidence_packs', 'memberships', 'roles', 'profiles', 'staff', 'staff_consents',
  'data_requests', 'legal_holds', 'invoices', 'payments', 'subscriptions', 'tenants', 'integrations', 'api_keys', 'support_tickets',
] as const;

/** Where a resource lives in the app, when it has a page of its own. */
const ROUTES: Record<string, (id: string) => string> = {
  alerts: (id) => `/alerts/${id}`,
  cameras: (id) => `/cameras/${id}`,
  sites: (id) => `/sites/${id}`,
  incidents: (id) => `/incidents/${id}`,
  roles: (id) => `/roles/${id}`,
  staff: (id) => `/staff/${id}`,
  data_requests: (id) => `/privacy/${id}`,
  legal_holds: (id) => `/legal-holds/${id}`,
  invoices: (id) => `/billing/invoices/${id}`,
  support_tickets: (id) => `/support/${id}`,
};
export const resourceHref = (type: string | null | undefined, id: string | null | undefined) => (type && id && ROUTES[type] ? ROUTES[type](id) : null);

/** True when the action was performed by WatchMAN support while viewing as a customer user. */
export const viaViewAs = (a: Pick<AuditEntry, 'details' | 'action'>) => Boolean(asRecord(a.details).impersonated_by) || (a.action ?? '').startsWith('support.impersonation');
