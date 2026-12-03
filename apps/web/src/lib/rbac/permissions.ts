/**
 * Permission catalogue (`resource:action`). The authoritative mapping lives in the
 * database (roles / role_permissions); this file mirrors the built-in roles so the UI
 * can (a) render the custom-role permission matrix and (b) run fully in mock mode.
 * Server-side guards always use the permissions returned by the gateway's /me.
 */
export const PERMISSION_GROUPS = {
  tenant: [
    'dashboard:view',
    'sites:read',
    'sites:write',
    'cameras:read',
    'cameras:write',
    'cameras:live',
    'cameras:manage',
    'zones:read',
    'zones:write',
    'rules:read',
    'rules:write',
    'alerts:read',
    'alerts:ack',
    'events:read',
    'clips:view',
    'evidence:export',
    'assistant:use',
    'assistant:audit',
    'reports:read',
    'staff:read',
    'staff:write',
    'consent:manage',
    'integrations:read',
    'integrations:write',
    'api_keys:manage',
    'webhooks:manage',
    'notifications:read',
    'notifications:write',
    'users:read',
    'users:write',
    'roles:manage',
    'billing:read',
    'billing:manage',
    'billing:retention',
    'privacy:read',
    'privacy:manage',
    'emergency:read',
    'emergency:trigger',
    'audit:read',
    // UI v2 (docs/ui-rebuild/SCREENS.md)
    'vehicles:read',
    'attendance:read',
    'attendance:write',
    'incidents:read',
    'incidents:write',
    'evidence:read',
    'schedules:read',
    'schedules:write',
    'legal_hold:read',
    'legal_hold:manage',
    'support:read',
    'support:create',
  ],
  admin: [
    'admin:overview',
    'admin:tenants',
    'admin:dealers',
    'admin:plans',
    'admin:billing',
    'admin:payments',
    'admin:tenant_status',
    'admin:retention',
    'admin:flags',
    'admin:ai',
    'admin:emergency',
    'admin:incidents',
    'admin:support',
    'admin:audit',
    'admin:health',
    'admin:maintenance',
    'admin:impersonate',
  ],
  dealer: ['dealer:customers', 'dealer:onboard', 'dealer:commissions', 'dealer:leads'],
  technician: ['tech:surveys', 'tech:checklist', 'tech:upload'],
} as const;

export type Permission =
  | (typeof PERMISSION_GROUPS.tenant)[number]
  | (typeof PERMISSION_GROUPS.admin)[number]
  | (typeof PERMISSION_GROUPS.dealer)[number]
  | (typeof PERMISSION_GROUPS.technician)[number];

export const ALL_PERMISSIONS: readonly Permission[] = [
  ...PERMISSION_GROUPS.tenant,
  ...PERMISSION_GROUPS.admin,
  ...PERMISSION_GROUPS.dealer,
  ...PERMISSION_GROUPS.technician,
];

export const ROLES = [
  'super_admin',
  'support_agent',
  'ops_engineer',
  'dealer_admin',
  'dealer_agent',
  'tenant_owner',
  'tenant_admin',
  'site_manager',
  'viewer',
  'auditor',
  'technician',
] as const;
export type BuiltinRole = (typeof ROLES)[number];

const TENANT_ALL = PERMISSION_GROUPS.tenant;
const READ_ONLY_TENANT: Permission[] = TENANT_ALL.filter(
  (p) => p.endsWith(':read') || p.endsWith(':view') || p === 'cameras:live' || p === 'clips:view',
);

export const BUILTIN_ROLE_PERMISSIONS: Record<BuiltinRole, readonly Permission[]> = {
  super_admin: [...PERMISSION_GROUPS.admin],
  support_agent: [
    'admin:overview',
    'admin:tenants',
    'admin:support',
    'admin:incidents',
    'admin:audit',
    'admin:impersonate',
  ],
  ops_engineer: [
    'admin:overview',
    'admin:health',
    'admin:incidents',
    'admin:maintenance',
    'admin:ai',
    'admin:emergency',
    'admin:flags',
  ],
  dealer_admin: [...PERMISSION_GROUPS.dealer, 'support:read', 'support:create'],
  dealer_agent: ['dealer:customers', 'dealer:onboard', 'dealer:leads', 'support:read', 'support:create'],
  tenant_owner: [...TENANT_ALL],
  // tenant_admin: no billing / DPDP execution, no retention-tier choice (tenant:write) and no
  // tenant-wide assistant history (conversation:read) — mirrors supabase reference_rbac.
  tenant_admin: TENANT_ALL.filter((p) => !['billing:manage', 'privacy:manage', 'billing:retention', 'assistant:audit', 'legal_hold:manage'].includes(p)),
  site_manager: [
    'dashboard:view',
    'sites:read',
    'cameras:read',
    'cameras:write',
    'cameras:live',
    'zones:read',
    'zones:write',
    'rules:read',
    'rules:write',
    'alerts:read',
    'alerts:ack',
    'events:read',
    'clips:view',
    'evidence:export',
    'assistant:use',
    'reports:read',
    'staff:read',
    'staff:write',
    'notifications:read',
    'emergency:read',
    'emergency:trigger',
    'vehicles:read',
    'attendance:read',
    'attendance:write',
    'incidents:read',
    'incidents:write',
    'evidence:read',
    'schedules:read',
    'schedules:write',
    'support:read',
    'support:create',
  ],
  viewer: ['dashboard:view', 'sites:read', 'cameras:read', 'cameras:live', 'alerts:read', 'events:read', 'clips:view', 'assistant:use', 'reports:read', 'vehicles:read', 'incidents:read', 'evidence:read', 'schedules:read'],
  auditor: [...READ_ONLY_TENANT.filter((p) => p !== 'cameras:live'), 'audit:read'],
  technician: [...PERMISSION_GROUPS.technician, 'support:read', 'support:create'],
};

/** Roles that must complete TOTP MFA (AAL2) before using the panel (failure mode P07). */
export const MFA_REQUIRED_ROLES: ReadonlySet<BuiltinRole> = new Set<BuiltinRole>([
  'super_admin',
  'support_agent',
  'ops_engineer',
  'dealer_admin',
  'tenant_owner',
  'tenant_admin',
]);

export function isBuiltinRole(role: string): role is BuiltinRole {
  return (ROLES as readonly string[]).includes(role);
}

export function requiresMfa(roles: readonly string[]): boolean {
  return roles.some((r) => isBuiltinRole(r) && MFA_REQUIRED_ROLES.has(r));
}

export function isPermission(value: string): value is Permission {
  return (ALL_PERMISSIONS as readonly string[]).includes(value);
}

/** Union of permissions of the given roles. Unknown roles contribute nothing (deny by default). */
export function permissionsForRoles(roles: readonly string[]): Permission[] {
  const set = new Set<Permission>();
  for (const role of roles) {
    if (isBuiltinRole(role)) BUILTIN_ROLE_PERMISSIONS[role].forEach((p) => set.add(p));
  }
  return [...set];
}

/**
 * Read-only "view as" (impersonation with audit): the staff member keeps their admin
 * permissions and gets only the read permissions of the tenant. No write permission
 * can ever be granted by impersonation.
 */
export function viewAsPermissions(staffPermissions: readonly Permission[]): Permission[] {
  if (!staffPermissions.includes('admin:impersonate')) return [...staffPermissions];
  return [...new Set<Permission>([...staffPermissions, ...READ_ONLY_TENANT])];
}

export function isWritePermission(p: Permission): boolean {
  return !(p.endsWith(':read') || p.endsWith(':view') || p === 'cameras:live' || p === 'clips:view');
}
