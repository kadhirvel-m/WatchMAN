'use client';
/**
 * Access helpers for users & roles: the gateway permissions the signed-in user actually holds (from their
 * memberships × roles, so "grant only what you hold" is exact), permission grouping for the matrix, role
 * labels and anti-escalation checks.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import type { Member, PermissionInfo, Role } from '@/lib/api/types';
import { useMe } from '@/components/common/me-context';
import { useMembers, useRoles } from './queries';

export const PERMISSION_GROUPS = ['monitoring', 'devices', 'people', 'notifications', 'compliance', 'other'] as const;
export type PermissionGroup = (typeof PERMISSION_GROUPS)[number];

const GROUP_OF: Record<string, PermissionGroup> = {
  alert: 'monitoring', event: 'monitoring', clip: 'monitoring', evidence: 'monitoring', incident: 'monitoring', vehicle: 'monitoring', attendance: 'monitoring',
  emergency: 'monitoring', conversation: 'monitoring', assistant: 'monitoring', report: 'monitoring',
  site: 'devices', camera: 'devices', zone: 'devices', rule: 'devices', schedule: 'devices', config: 'devices', maintenance: 'devices', connector: 'devices', survey: 'devices',
  member: 'people', role: 'people', staff: 'people', staff_consent: 'people', face_template: 'people', pii: 'people',
  alert_policy: 'notifications', notification: 'notifications', integration: 'notifications', api_key: 'notifications', erp_record: 'notifications',
  billing: 'compliance', retention: 'compliance', data_request: 'compliance', legal_hold: 'compliance', audit: 'compliance', tenant: 'compliance', support_ticket: 'compliance',
};
export const groupOf = (perm: string): PermissionGroup => GROUP_OF[perm.split(':')[0] ?? ''] ?? 'other';

export interface MatrixResource {
  resource: string;
  group: PermissionGroup;
  perms: PermissionInfo[];
}

/** Tenant-grantable catalogue grouped by resource (platform-only keys never appear). */
export function groupCatalog(catalog: readonly PermissionInfo[]): { group: PermissionGroup; resources: MatrixResource[] }[] {
  const byRes = new Map<string, MatrixResource>();
  for (const p of catalog) {
    if (p.PlatformOnly) continue;
    const [resource] = p.Key.split(':');
    if (!resource) continue;
    const row = byRes.get(resource) ?? { resource, group: groupOf(p.Key), perms: [] };
    row.perms.push(p);
    byRes.set(resource, row);
  }
  return PERMISSION_GROUPS.map((group) => ({
    group,
    resources: [...byRes.values()].filter((r) => r.group === group).sort((a, b) => a.resource.localeCompare(b.resource)),
  })).filter((g) => g.resources.length);
}

export const grantable = (catalog: readonly PermissionInfo[]) => new Set(catalog.filter((p) => !p.PlatformOnly).map((p) => p.Key));

export const ROLE_KEY_RE = /^[a-z][a-z0-9_]{1,62}$/;
export function roleKeyFrom(name: string): string {
  const base = name.trim().toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
  return /^[a-z][a-z0-9_]{1,}$/.test(base) ? base : `role_${base || 'custom'}`.slice(0, 40);
}

/** Label for a role: built-in roles are translated, custom roles use their name. */
export function useRoleLabel() {
  const t = useTranslations('shell.roles') as unknown as ((k: string) => string) & { has: (k: string) => boolean };
  return (r: { key?: string | null; name?: string | null; is_system?: boolean | null } | string | null | undefined, roles?: readonly Role[]) => {
    const role = typeof r === 'string' ? (roles?.find((x) => x.key === r) ?? { key: r }) : r;
    const key = role?.key ?? '';
    if ((role as Role | undefined)?.is_system === false) return (role as Role).name ?? key;
    if (t.has(key)) return t(key);
    return (role as Role | undefined)?.name ?? key.replace(/_/g, ' ');
  };
}

export interface MyAccess {
  /** Gateway permissions held in the active tenant (union of my memberships' roles). */
  held: Set<string>;
  myMemberships: Member[];
  myRoleKeys: Set<string>;
  ready: boolean;
}

export function useMyAccess(): MyAccess {
  const { me, can } = useMe();
  const members = useMembers(can('users:read'));
  const roles = useRoles(can('users:read'));
  return useMemo(() => {
    const mine = (members.data ?? []).filter((m) => m.user_id === me.user.id);
    const keys = new Set(mine.map((m) => m.role_key));
    const held = new Set((roles.data ?? []).filter((r) => keys.has(r.key ?? '')).flatMap((r) => (r.permissions ?? [])));
    return { held, myMemberships: mine, myRoleKeys: keys, ready: Boolean(members.data && roles.data) };
  }, [members.data, roles.data, me.user.id]);
}

/** Permissions of a role the user does not hold (anti-escalation: such a role cannot be granted). */
export const missingFor = (role: Pick<Role, 'permissions'>, held: Set<string>) => (role.permissions ?? []).filter((p) => !held.has(p));

/** Permissions that keep someone able to administer access. Removing them from your own role locks you out. */
export const ADMIN_PERMS = ['role:manage', 'member:manage'] as const;
