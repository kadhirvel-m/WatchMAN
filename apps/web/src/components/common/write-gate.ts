'use client';
/**
 * Write gating shared by every area (U5 offline, U11 non-payment read-only, U14 view-as, U7 permission).
 * The tenant's billing state comes from GET /me (`billing_state`); a write rejected with a read-only 403 also closes
 * the gate for the rest of the session (the shell's /me may be older than the dunning job).
 */
import { useSyncExternalStore } from 'react';
import { ApiError } from '@/lib/api/client';
import type { PermissionRequirement } from '@/lib/rbac/check';
import { useMe } from './me-context';
import { useOnline } from './use-online';

const tenantReadOnly = {
  value: false,
  listeners: new Set<() => void>(),
  set(v: boolean) {
    this.value = v;
    this.listeners.forEach((l) => l());
  },
};

/** Call from mutation error handlers: a 403 saying the tenant is read-only (non-payment) closes the write gate. */
export function noteWriteError(err: unknown) {
  if (err instanceof ApiError && err.status === 403 && /read_only|suspended|tenant_read_only|non_payment|paused/i.test(`${err.problem.title} ${err.problem.code ?? ''}`) && err.problem.title !== 'read_only_impersonation') tenantReadOnly.set(true);
}

/** Test hook: reopen the gate closed by noteWriteError. */
export function resetWriteGate() {
  tenantReadOnly.set(false);
}

export type WriteBlock = 'viewAs' | 'offline' | 'tenantReadOnly' | 'forbidden';

/** Can the user write right now? Returns the reason when not (for disabled-button tooltips and banners). */
export function useWriteGate(perm?: PermissionRequirement) {
  const { me, can, readOnly } = useMe();
  const online = useOnline();
  const noted = useSyncExternalStore(
    (cb) => {
      tenantReadOnly.listeners.add(cb);
      return () => tenantReadOnly.listeners.delete(cb);
    },
    () => tenantReadOnly.value,
    () => false,
  );
  const billingRo = me.billing?.state === 'read_only' || me.billing?.state === 'paused';
  const tenantRo = noted || billingRo;
  const reason: WriteBlock | null = readOnly ? 'viewAs' : tenantRo ? 'tenantReadOnly' : !online ? 'offline' : perm && !can(perm) ? 'forbidden' : null;
  return { allowed: reason === null, reason, tenantReadOnly: tenantRo, online };
}
