import { useIsOnline } from '@/offline/network';
import { useOutboxItems } from '@/offline/outboxRuntime';
import { useAuth } from '@/auth/AuthProvider';
import { getConfig } from '@/config/env';
import { useScenario } from '@/demo/scenario';
import { useNow } from '@/lib/hooks';

import { useEmergencies, usePlatformStatus } from './queries';

export type AppStatus = {
  online: boolean;
  queued: number;
  readOnly: boolean;
  maintenance: { reason: string; endsAt: string } | null;
  emergency: { action: string; until: string | null } | null;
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
  const mw = signedIn ? ps.data?.maintenance.find((m) => Date.parse(m.starts_at) <= now && Date.parse(m.ends_at) > now) : undefined;
  const active = signedIn ? em.data?.items.find((e) => e.action === 'panic' || e.action === 'lockdown') ?? em.data?.items[0] : undefined;
  return {
    online,
    queued,
    readOnly: !!me?.read_only,
    maintenance: mw ? { reason: mw.reason, endsAt: mw.ends_at } : null,
    emergency: active ? { action: active.action, until: active.until ?? null } : null,
    stale: meIsStale || stale,
    demo: getConfig().mock,
  };
}
