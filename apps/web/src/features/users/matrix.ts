import { PERMISSION_GROUPS } from '@/lib/rbac/permissions';

export interface MatrixRow {
  resource: string;
  actions: { action: string; permission: string }[];
}

/** Groups tenant-scoped permissions by resource for the custom-role matrix. Admin permissions are never grantable by tenants. */
export function permissionMatrix(): { rows: MatrixRow[]; actions: string[] } {
  const rows = new Map<string, MatrixRow>();
  const actions = new Set<string>();
  for (const p of PERMISSION_GROUPS.tenant) {
    const [resource, action] = p.split(':') as [string, string];
    actions.add(action);
    const row = rows.get(resource) ?? { resource, actions: [] };
    row.actions.push({ action, permission: p });
    rows.set(resource, row);
  }
  return { rows: [...rows.values()], actions: [...actions] };
}

export function sanitizeCustomRolePermissions(perms: readonly string[]): string[] {
  const allowed = new Set<string>(PERMISSION_GROUPS.tenant);
  return [...new Set(perms)].filter((p) => allowed.has(p)).sort();
}
