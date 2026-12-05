/**
 * Adapter between the gateway's principal/grant model (services/gateway, GET /api/v1/me)
 * and the web app's UI permission catalogue (src/lib/rbac/permissions.ts).
 *
 * The gateway names permissions `resource:action` in the singular (e.g. `alert:ack`,
 * `camera:live_view`, `platform:ops`). The UI catalogue predates that contract; this file is
 * the only place that knows both vocabularies, so either side can evolve independently.
 * UI permissions that already match are passed through unchanged.
 */
import type { GatewayMe, Me } from '@/lib/api/types';
import { ALL_PERMISSIONS, isPermission, isWritePermission, requiresMfa, type Permission } from './permissions';

/** UI permission ← any of these gateway permissions. */
export const GATEWAY_PERMISSION_MAP: Record<Permission, readonly string[]> = {
  'dashboard:view': ['alert:read', 'camera:read'],
  'sites:read': ['site:read'],
  'sites:write': ['site:write'],
  'cameras:read': ['camera:read'],
  'cameras:write': ['camera:write', 'camera:credentials_write'],
  'cameras:live': ['camera:live_view'],
  'cameras:manage': ['camera:manage'],
  'zones:read': ['zone:read'],
  'zones:write': ['zone:write'],
  'rules:read': ['rule:read'],
  'rules:write': ['rule:write'],
  'alerts:read': ['alert:read'],
  'alerts:ack': ['alert:ack'],
  'events:read': ['event:read'],
  'clips:view': ['clip:read'],
  'evidence:export': ['evidence:create', 'clip:export'],
  'assistant:use': ['assistant:use'],
  'assistant:audit': ['conversation:read'],
  'reports:read': ['report:read'],
  'staff:read': ['staff:read'],
  'staff:write': ['staff:write'],
  'consent:manage': ['staff_consent:write'],
  'integrations:read': ['integration:read'],
  'integrations:write': ['integration:write'],
  'api_keys:manage': ['api_key:manage'],
  'webhooks:manage': ['integration:write'],
  'notifications:read': ['alert_policy:read'],
  'notifications:write': ['alert_policy:write'],
  'users:read': ['member:read'],
  'users:write': ['member:manage'],
  'roles:manage': ['role:manage'],
  'billing:read': ['billing:read'],
  'billing:manage': ['billing:manage'],
  'billing:retention': ['tenant:write'],
  'privacy:read': ['data_request:read', 'retention:read'],
  'privacy:manage': ['data_request:create'],
  'emergency:read': ['emergency:read'],
  'emergency:trigger': ['emergency:trigger'],
  'audit:read': ['audit:read'],
  'vehicles:read': ['vehicle:read'],
  'attendance:read': ['attendance:read'],
  'attendance:write': ['attendance:write'],
  'incidents:read': ['incident:read'],
  'incidents:write': ['incident:write'],
  'evidence:read': ['evidence:read'],
  'schedules:read': ['schedule:read'],
  'schedules:write': ['schedule:write'],
  'legal_hold:read': ['legal_hold:read'],
  'legal_hold:manage': ['legal_hold:manage'],
  'support:read': ['support_ticket:read'],
  'support:create': ['support_ticket:create'],
  'admin:overview': ['platform:ops', 'tenant:create'],
  'admin:tenants': ['tenant:create', 'tenant:suspend'],
  'admin:dealers': ['dealer:write'],
  'admin:plans': ['plan:manage'],
  'admin:billing': ['plan:manage'],
  'admin:payments': ['billing:manage'],
  'admin:tenant_status': ['tenant:suspend'],
  'admin:retention': ['retention:manage'],
  'admin:flags': ['feature_flag:manage'],
  'admin:ai': ['ai_config:manage'],
  'admin:emergency': ['platform:ops'],
  'admin:incidents': ['incident:write'],
  'admin:support': ['support_ticket:manage'],
  'admin:audit': ['platform:ops'],
  'admin:health': ['platform:ops'],
  'admin:maintenance': ['platform:ops'],
  'admin:impersonate': ['platform:impersonate'],
  'dealer:customers': ['dealer:manage_tenants'],
  'dealer:onboard': ['dealer:manage_tenants'],
  'dealer:commissions': ['commission:read'],
  'dealer:leads': ['dealer:read'],
  'tech:surveys': ['survey:read'],
  'tech:checklist': ['survey:write'],
  'tech:upload': ['survey:write'],
};

const TECH_ROLES = new Set(['technician', 'ops_engineer', 'super_admin']);

export function mapGatewayPermissions(gateway: readonly string[], roles: readonly string[] = []): Permission[] {
  const have = new Set(gateway);
  const out = new Set<Permission>();
  for (const p of ALL_PERMISSIONS) {
    if (have.has(p) || GATEWAY_PERMISSION_MAP[p].some((g) => have.has(g))) out.add(p);
  }
  // The technician portal is a persona, not just a permission: survey access alone (e.g. an owner
  // reading a survey of their own site) must not turn the tech portal on.
  if (!roles.some((r) => TECH_ROLES.has(r))) for (const p of ['tech:surveys', 'tech:checklist', 'tech:upload'] as const) out.delete(p);
  for (const p of gateway) if (isPermission(p)) out.add(p);
  return [...out];
}

/**
 * Converts the gateway principal (GET /api/v1/me, enriched in contract v1.1) into the web `Me`
 * for the active tenant. Under a support view-as token the gateway already returns the target
 * user's principal with `read_only: true` + `impersonated_by`; writes are then hidden as well.
 */
export function adaptGatewayMe(raw: GatewayMe, opts: { tenantId: string | null; now?: Date }): Me {
  const now = opts.now ?? new Date();
  const grants = (raw.grants ?? []).filter((g) => !g.expires_at || new Date(g.expires_at) > now);
  const roles = [...new Set([...(raw.roles ?? []), ...grants.map((g) => g.role)])];
  const tenants = (raw.tenants ?? []).map((t) => ({ id: t.id, name: t.name, vertical: t.vertical }));
  const tenantIds = tenants.map((t) => t.id);
  const active = raw.tenant_id && tenantIds.includes(raw.tenant_id)
    ? raw.tenant_id
    : tenantIds.includes(opts.tenantId ?? '') ? opts.tenantId : (raw.default_tenant_id && tenantIds.includes(raw.default_tenant_id) ? raw.default_tenant_id : (tenantIds[0] ?? null));
  // Effective permissions: platform/dealer grants + the active tenant's permissions (computed by the gateway per tenant).
  const tenantPerms = raw.tenants?.find((t) => t.id === active)?.permissions ?? [];
  const globalPerms = grants.filter((g) => g.scope_type === 'global' || g.scope_type === 'dealer').flatMap((g) => g.permissions);
  const scopedPerms = grants.filter((g) => (g.scope_type === 'tenant' || g.scope_type === 'site') && g.tenant_id === active).flatMap((g) => g.permissions);
  const gatewayPerms = active ? [...tenantPerms, ...globalPerms, ...scopedPerms] : [...raw.permissions, ...globalPerms];
  let permissions = mapGatewayPermissions(gatewayPerms, roles);
  // The super-admin portal is for WatchMAN staff only: a dealer that may create tenants (tenant:create) is not staff.
  if (!raw.is_platform_staff) permissions = permissions.filter((p) => !p.startsWith('admin:'));

  const readOnly = Boolean(raw.read_only || raw.impersonated_by);
  let viewAs: Me['view_as'] = null;
  if (readOnly && active) {
    permissions = permissions.filter((p) => isPermission(p) && !isWritePermission(p));
    viewAs = { tenant_id: active, tenant_name: tenants.find((t) => t.id === active)?.name ?? active.slice(0, 8), impersonated_by: raw.impersonated_by ?? null };
  }

  const memberships: Me['memberships'] = grants.map((g) => ({
    role: g.role,
    scope_type: g.scope_type,
    scope_id: g.tenant_id ?? g.dealer_id ?? g.site_id ?? null,
    scope_name: g.tenant_id ? (tenants.find((t) => t.id === g.tenant_id)?.name ?? null) : null,
  }));
  const phone = raw.profile?.phone_e164 ?? null;
  const activeTenant = raw.tenants?.find((t) => t.id === active);
  const billingState = activeTenant?.billing_state ?? raw.billing_state;
  const billing: Me['billing'] = billingState
    ? { state: billingState, grace_until: activeTenant?.grace_until ?? null, read_only_since: activeTenant?.read_only_since ?? null, paused_since: activeTenant?.paused_since ?? null }
    : null;
  const forActive = <X extends { tenant_id: string }>(xs: X[] | undefined) => (xs ?? []).filter((x) => !active || x.tenant_id === active);
  return {
    user: {
      id: raw.user_id,
      email: raw.profile?.email ?? null,
      phone_last4: raw.phone_last4 ?? (phone ? phone.slice(-4) : null),
      full_name: raw.display_name || raw.profile?.full_name || raw.profile?.email || 'WatchMAN user',
      locale: raw.locale === 'ta' ? 'ta' : 'en',
    },
    memberships,
    roles,
    permissions,
    tenants,
    sites: raw.sites ?? [],
    active_tenant_id: active,
    mfa_required: Boolean(raw.profile?.mfa_required) || Boolean(raw.is_platform_staff) || requiresMfa(roles),
    view_as: viewAs,
    billing,
    active_maintenance: forActive(raw.active_maintenance),
    active_emergencies: forActive(raw.active_emergencies),
  };
}
