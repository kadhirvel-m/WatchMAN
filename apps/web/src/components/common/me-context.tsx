'use client';
import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { can, type PermissionRequirement } from '@/lib/rbac/check';
import type { Me } from '@/lib/api/types';

export interface MeValue {
  me: Me;
  permissions: ReadonlySet<string>;
  readOnly: boolean;
  can: (req: PermissionRequirement) => boolean;
  activeTenant: Me['tenants'][number] | null;
}

const MeContext = createContext<MeValue | null>(null);

export function MeProvider({ me, children }: { me: Me; children: ReactNode }) {
  const value = useMemo<MeValue>(() => {
    const permissions = new Set(me.permissions);
    const readOnly = me.view_as !== null;
    return {
      me,
      permissions,
      readOnly,
      // In read-only "view as" mode every write is denied client-side as well (server enforces too).
      can: (req) => can(permissions, req) && !(readOnly && typeof req === 'string' && isWrite(req)),
      activeTenant: me.tenants.find((t) => t.id === me.active_tenant_id) ?? null,
    };
  }, [me]);
  return <MeContext.Provider value={value}>{children}</MeContext.Provider>;
}

function isWrite(p: string): boolean {
  return !(p.endsWith(':read') || p.endsWith(':view') || p === 'cameras:live' || p === 'clips:view' || p.startsWith('admin:'));
}

export function useMe(): MeValue {
  const v = useContext(MeContext);
  if (!v) throw new Error('useMe must be used within MeProvider');
  return v;
}

/** Renders children only when the permission requirement is met (cosmetic; server guards are authoritative). */
export function Can({ perm, children, fallback = null }: { perm: PermissionRequirement; children: ReactNode; fallback?: ReactNode }) {
  const { can: check } = useMe();
  return <>{check(perm) ? children : fallback}</>;
}
