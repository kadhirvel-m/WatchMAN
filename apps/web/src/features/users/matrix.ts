import type { PermissionInfo } from '@/lib/api/types';

export interface MatrixRow {
  resource: string;
  actions: { action: string; permission: string }[];
}

/**
 * Groups the gateway permission catalogue (GET /permissions) by resource for the custom-role matrix.
 * Platform-only permissions are never grantable by tenants.
 */
export function permissionMatrix(catalog: readonly PermissionInfo[]): { rows: MatrixRow[]; actions: string[] } {
  const rows = new Map<string, MatrixRow>();
  const actions = new Set<string>();
  for (const p of catalog) {
    if (p.PlatformOnly) continue;
    const [resource, action] = p.Key.split(':') as [string, string];
    if (!resource || !action) continue;
    actions.add(action);
    const row = rows.get(resource) ?? { resource, actions: [] };
    row.actions.push({ action, permission: p.Key });
    rows.set(resource, row);
  }
  return { rows: [...rows.values()].sort((a, b) => a.resource.localeCompare(b.resource)), actions: [...actions].sort() };
}

export function sanitizeCustomRolePermissions(perms: readonly string[], catalog: readonly PermissionInfo[]): string[] {
  const allowed = new Set(catalog.filter((p) => !p.PlatformOnly).map((p) => p.Key));
  return [...new Set(perms)].filter((p) => allowed.has(p)).sort();
}

/** Role key for a new custom role (roles.key: lowercase snake case). */
export function roleKeyFrom(name: string): string {
  const base = name.trim().toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32);
  return /^[a-z]/.test(base) ? base : `role_${base || Date.now().toString(36)}`;
}

export const humanize = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
