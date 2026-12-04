import { useIsOnline } from '@/offline/network';
import { useOutboxItems } from '@/offline/outboxRuntime';
import { useAuth } from '@/auth/AuthProvider';
import { getConfig } from '@/config/env';
import { useScenario } from '@/demo/scenario';
import { useNow } from '@/lib/hooks';

import type { BillingState } from '@/api/types';

import { useEmergencies, usePlatformStatus } from './queries';

export type AppStatus = {
  online: boolean;
  queued: number;
  readOnly: boolean;
  /** Non-payment state from /me (grace → read_only → paused); `graceUntil` for the grace strip. */
  billing: { state: BillingState; graceUntil: string | null };
  maintenance: { reason: string; endsAt: string; scope: string } | null;
  emergency: { action: string; until: string | null; drill: boolean; count: number } | null;
  stale: boolean;
  demo: boolean;
};

/** Cross-cutting state shown in the banner stack on every screen. */
export function useAppStatus(): AppStatus {
  const online = useIsOnline();
  const queued = useOutboxItems().filter((i) => i.status !== 'failed').length;
  const { me, meIsStale, status } = useAuth();
  const signedIn = status === 'signedIn';
  const ps = usePlatformStatus(signedIn);
  const em = useEmergencies(signedIn && !!me?.tenant_id);
  const stale = useScenario((s) => s.stale);
  const now = useNow(30_000);
  const live = (m: { starts_at: string; ends_at: string }) => Date.parse(m.starts_at) <= now && Date.parse(m.ends_at) > now;
  // Tenant / site windows from the /me snapshot first, then platform-wide windows from /status.
  const mine = signedIn ? me?.active_maintenance.find(live) : undefined;
  const platform = signedIn && !mine ? ps.data?.maintenance.find(live) : undefined;
  const mw = mine ? { reason: mine.reason ?? '', endsAt: mine.ends_at, scope: mine.scope } : platform ? { reason: platform.reason, endsAt: platform.ends_at, scope: 'platform' } : null;
  // GET /emergency (emergency:read) is fresher; the /me snapshot covers every role and carries the drill flag.
  const snapshot = signedIn ? (me?.active_emergencies ?? []) : [];
  const drill = new Map(snapshot.map((e) => [e.id, e.is_drill]));
  const listed = signedIn && em.isSuccess ? em.data.items.map((e) => ({ id: e.emergency_id, action: e.action, until: e.until ?? null })) : snapshot.map((e) => ({ id: e.id, action: e.action, until: e.expires_at ?? null }));
  const active = listed.find((e) => e.action === 'panic' || e.action === 'lockdown') ?? listed[0];
  const tenant = me?.tenants.find((tn) => tn.tenant_id === me.tenant_id) ?? me?.tenants[0];
  const billingState: BillingState = me?.billing_state ?? tenant?.billing_state ?? (me?.read_only ? 'read_only' : 'active');
  return {
    online,
    queued,
    readOnly: !!me?.read_only || billingState === 'read_only' || billingState === 'paused',
    billing: { state: billingState, graceUntil: tenant?.grace_until ?? null },
    maintenance: mw,
    emergency: active ? { action: active.action, until: active.until, drill: drill.get(active.id) ?? false, count: listed.length } : null,
    stale: meIsStale || stale,
    demo: getConfig().mock,
  };
}
