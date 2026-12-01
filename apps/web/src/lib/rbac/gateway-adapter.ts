/**
 * Adapter between the gateway's principal/grant model (services/gateway, GET /api/v1/me)
 * and the web app's UI permission catalogue (src/lib/rbac/permissions.ts).
 *
 * The gateway names permissions `resource:action` in the singular (e.g. `alert:ack`,
 * `camera:live_view`, `platform:ops`). The UI catalogue predates that contract; this file is
 * the only place that knows both vocabularies, so either side can evolve independently.
 * UI permissions that already match are passed through unchanged.
 */
import type { Me, Membership, TenantRef } from '@/lib/api/types';
import { ALL_PERMISSIONS, isPermission, requiresMfa, viewAsPermissions, type Permission } from './permissions';

/** UI permission ← any of these gateway permissions. */
export const GATEWAY_PERMISSION_MAP: Record<Permission, readonly string[]> = {
  'dashboard:view': ['alert:read', 'camera:read'],
  'sites:read': ['site:read'],
  'sites:write': ['site:write'],
  'cameras:read': ['camera:read'],
  'cameras:write': ['camera:write', 'camera:credentials_write'],
  'cameras:live': ['camera:live_view'],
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
  'privacy:read': ['data_request:read', 'retention:read'],
  'privacy:manage': ['data_request:create', 'retention:manage'],
  'emergency:read': ['emergency:read'],
  'emergency:trigger': ['emergency:trigger'],
  'audit:read': ['audit:read'],
  'admin:overview': ['platform:ops', 'tenant:create'],
  'admin:tenants': ['tenant:create', 'tenant:suspend'],
  'admin:dealers': ['dealer:write'],
  'admin:plans': ['plan:manage'],
  'admin:billing': ['plan:manage'],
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
  'dealer:leads': ['dealer:manage_tenants'],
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

export interface GatewayGrant {
  role: string;
  scope_type: 'global' | 'dealer' | 'tenant' | 'site';
  tenant_id?: string | null;
  site_id?: string | null;
  dealer_id?: string | null;
  expires_at?: string | null;
  permissions: string[];
}
export interface GatewayMe {
  user_id: string;
  is_platform_staff?: boolean;
  mfa_verified?: boolean;
  grants?: GatewayGrant[];
  profile?: { full_name?: string | null; email?: string | null; phone_e164?: string | null; locale?: string | null; mfa_required?: boolean | null } | null;
}

/** Converts the gateway principal into the web `Me` for the active tenant (and optional read-only view-as). */
export function adaptGatewayMe(raw: GatewayMe, opts: { tenantId: string | null; viewAs: string | null; tenantNames: Record<string, TenantRef>; now?: Date }): Me {
  const now = opts.now ?? new Date();
  const grants = (raw.grants ?? []).filter((g) => !g.expires_at || new Date(g.expires_at) > now);
  const roles = [...new Set(grants.map((g) => g.role))];
  const tenantIds = [...new Set(grants.filter((g) => g.tenant_id).map((g) => g.tenant_id!))];
  let active = tenantIds.includes(opts.tenantId ?? '') ? opts.tenantId : (tenantIds[0] ?? null);
  const applicable = grants.filter((g) => g.scope_type === 'global' || g.scope_type === 'dealer' || (active !== null && g.tenant_id === active));
  let permissions = mapGatewayPermissions(applicable.flatMap((g) => g.permissions), roles);
  const tenants: TenantRef[] = tenantIds.map((id) => opts.tenantNames[id] ?? { id, name: id.slice(0, 8), vertical: 'jewellery' });

  let viewAs: Me['view_as'] = null;
  if (opts.viewAs && permissions.includes('admin:impersonate')) {
    const t = opts.tenantNames[opts.viewAs] ?? { id: opts.viewAs, name: opts.viewAs.slice(0, 8), vertical: 'jewellery' as const };
    permissions = viewAsPermissions(permissions);
    viewAs = { tenant_id: t.id, tenant_name: t.name, started_at: now.toISOString() };
    active = t.id;
    if (!tenants.some((x) => x.id === t.id)) tenants.push(t);
  }

  const memberships: Membership[] = grants.map((g) => ({
    role: g.role,
    scope_type: g.scope_type,
    scope_id: g.tenant_id ?? g.dealer_id ?? g.site_id ?? null,
    scope_name: g.tenant_id ? (opts.tenantNames[g.tenant_id]?.name ?? null) : null,
  }));
  const phone = raw.profile?.phone_e164 ?? null;
  return {
    user: {
      id: raw.user_id,
      email: raw.profile?.email ?? null,
      phone_last4: phone ? phone.slice(-4) : null,
      full_name: raw.profile?.full_name ?? raw.profile?.email ?? 'WatchMAN user',
      locale: raw.profile?.locale === 'ta' ? 'ta' : 'en',
    },
    memberships,
    roles,
    permissions,
    tenants,
    active_tenant_id: active,
    mfa_required: Boolean(raw.profile?.mfa_required) || Boolean(raw.is_platform_staff) || requiresMfa(roles),
    view_as: viewAs,
  };
}
