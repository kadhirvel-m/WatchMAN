import type { Me, Role } from '@/api/types';

export type AppMode = 'customer' | 'technician';

export const CUSTOMER_ROLES: readonly Role[] = ['tenant_owner', 'tenant_admin', 'site_manager', 'viewer'];
export const TECHNICIAN_ROLES: readonly Role[] = ['technician'];

export type ModeSelection =
  | { kind: 'mode'; mode: AppMode; available: readonly AppMode[] }
  | { kind: 'unsupported'; reason: 'no_app_role' };

/**
 * Selects the app mode from the user's roles. Users holding both customer and
 * technician roles get the customer mode by default (safety: alerts first) unless
 * they explicitly chose technician mode on this device. Roles the mobile app does
 * not serve (super_admin, dealer_*, auditor …) are directed to the web panel.
 */
export function selectMode(roles: readonly Role[], preferred: AppMode | null = null): ModeSelection {
  const available: AppMode[] = [];
  if (roles.some((r) => CUSTOMER_ROLES.includes(r))) available.push('customer');
  if (roles.some((r) => TECHNICIAN_ROLES.includes(r))) available.push('technician');
  if (available.length === 0) return { kind: 'unsupported', reason: 'no_app_role' };
  const mode = preferred && available.includes(preferred) ? preferred : available[0]!;
  return { kind: 'mode', mode, available };
}

/**
 * Gateway permission keys the app gates on (services/gateway/internal/domain/permissions_gen.go — the same
 * keys /me returns). Emergency controls, SOS and deterrence all need emergency:trigger server-side.
 */
export type Permission =
  | 'alert:read'
  | 'alert:ack'
  | 'emergency:trigger'
  | 'assistant:use'
  | 'camera:read'
  | 'camera:live_view'
  | 'clip:export'
  | 'evidence:create'
  | 'schedule:write'
  | 'alert_policy:write'
  | 'staff:read'
  | 'face_template:write';

/** Role defaults used only when the server did not send explicit permissions (mirrors the gateway role seeds). Server-side RBAC is authoritative. */
const ROLE_DEFAULTS: Partial<Record<Role, readonly Permission[]>> = {
  tenant_owner: ['alert:read', 'alert:ack', 'emergency:trigger', 'assistant:use', 'camera:read', 'camera:live_view', 'clip:export', 'evidence:create', 'schedule:write', 'alert_policy:write', 'staff:read', 'face_template:write'],
  tenant_admin: ['alert:read', 'alert:ack', 'assistant:use', 'camera:read', 'camera:live_view', 'clip:export', 'evidence:create', 'schedule:write', 'alert_policy:write', 'staff:read', 'face_template:write'],
  site_manager: ['alert:read', 'alert:ack', 'assistant:use', 'camera:read', 'camera:live_view', 'clip:export', 'evidence:create', 'schedule:write', 'staff:read', 'face_template:write'],
  viewer: ['alert:read', 'alert:ack', 'assistant:use', 'camera:read', 'camera:live_view'],
};

export function hasPermission(me: Pick<Me, 'roles' | 'permissions'> | null | undefined, p: Permission): boolean {
  if (!me) return false;
  if (me.permissions.length > 0) return me.permissions.includes(p);
  return me.roles.some((r) => ROLE_DEFAULTS[r]?.includes(p) ?? false);
}
