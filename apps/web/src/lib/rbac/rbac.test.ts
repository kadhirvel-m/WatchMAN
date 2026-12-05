import { describe, expect, it } from 'vitest';
import { ALL_PERMISSIONS, BUILTIN_ROLE_PERMISSIONS, isWritePermission, permissionsForRoles, requiresMfa, ROLES, viewAsPermissions } from './permissions';
import { can } from './check';
import { homeFor, NAV, visibleNav } from '@/lib/nav';

describe('RBAC permission checks', () => {
  it('denies by default for missing / empty grants', () => {
    expect(can(undefined, 'alerts:read')).toBe(false);
    expect(can([], 'alerts:read')).toBe(false);
    expect(can(['alerts:read'], { anyOf: [] })).toBe(false);
    expect(can(['alerts:read'], { allOf: [] })).toBe(false);
  });

  it('supports single, anyOf and allOf requirements (array and Set)', () => {
    const g = ['alerts:read', 'alerts:ack'];
    expect(can(g, 'alerts:ack')).toBe(true);
    expect(can(new Set(g), { anyOf: ['users:write', 'alerts:read'] })).toBe(true);
    expect(can(g, { allOf: ['alerts:read', 'users:write'] })).toBe(false);
  });

  it('unknown roles grant nothing', () => {
    expect(permissionsForRoles(['root', 'admin'])).toEqual([]);
  });

  it('every built-in role only references catalogued permissions', () => {
    for (const r of ROLES) for (const p of BUILTIN_ROLE_PERMISSIONS[r]) expect(ALL_PERMISSIONS).toContain(p);
  });

  it('viewers and auditors cannot change anything (the assistant enforces read-only tools itself)', () => {
    for (const role of ['viewer', 'auditor'] as const) {
      expect(BUILTIN_ROLE_PERMISSIONS[role].filter(isWritePermission).filter((p) => p !== 'assistant:use')).toEqual([]);
    }
  });

  it('tenant roles never receive WatchMAN admin permissions', () => {
    for (const role of ['tenant_owner', 'tenant_admin', 'site_manager', 'viewer', 'auditor'] as const) {
      expect(BUILTIN_ROLE_PERMISSIONS[role].some((p) => p.startsWith('admin:'))).toBe(false);
    }
  });

  it('P07: staff and admin roles require TOTP MFA, operational roles do not', () => {
    for (const r of ['super_admin', 'support_agent', 'ops_engineer', 'tenant_owner', 'tenant_admin', 'dealer_admin']) expect(requiresMfa([r])).toBe(true);
    for (const r of ['site_manager', 'viewer', 'auditor', 'technician', 'dealer_agent']) expect(requiresMfa([r])).toBe(false);
    expect(requiresMfa(['viewer', 'tenant_owner'])).toBe(true);
  });

  it('view-as (impersonation) adds only read permissions and requires admin:impersonate', () => {
    const support = permissionsForRoles(['support_agent']);
    const viewing = viewAsPermissions(support);
    const added = viewing.filter((p) => !support.includes(p));
    expect(added.length).toBeGreaterThan(0);
    expect(added.filter(isWritePermission)).toEqual([]);
    const ops = permissionsForRoles(['ops_engineer']);
    expect(viewAsPermissions(ops)).toEqual(ops);
  });
});

describe('role-aware navigation', () => {
  it('hides items the user cannot access and drops empty groups', () => {
    const viewer = visibleNav(permissionsForRoles(['viewer']));
    const hrefs = viewer.flatMap((g) => g.items.map((i) => i.href));
    expect(hrefs).toContain('/alerts');
    expect(hrefs).not.toContain('/users');
    expect(hrefs).not.toContain('/admin');
    expect(viewer.map((g) => g.key)).not.toContain('admin');
  });

  it('super admin sees only the admin portal', () => {
    const groups = visibleNav(permissionsForRoles(['super_admin'])).map((g) => g.key);
    expect(groups).toEqual(['admin', 'adminBilling', 'adminAi', 'adminOps']);
  });

  it('routes each persona to its portal home', () => {
    expect(homeFor(permissionsForRoles(['super_admin']))).toBe('/admin');
    expect(homeFor(permissionsForRoles(['tenant_owner']))).toBe('/dashboard');
    expect(homeFor(permissionsForRoles(['dealer_admin']))).toBe('/dealer');
    expect(homeFor(permissionsForRoles(['technician']))).toBe('/tech');
    expect(homeFor([])).toBe('/forbidden');
    expect(homeFor(viewAsPermissions(permissionsForRoles(['support_agent'])), true)).toBe('/dashboard');
  });

  it('every nav item is guarded by a catalogued permission', () => {
    for (const g of NAV) for (const i of g.items) {
      const reqs = typeof i.perm === 'string' ? [i.perm] : 'anyOf' in i.perm ? i.perm.anyOf : i.perm.allOf;
      for (const p of reqs) expect(ALL_PERMISSIONS).toContain(p);
    }
  });
});
