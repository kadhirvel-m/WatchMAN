/**
 * Realtime alert updates. Production: Supabase Realtime postgres_changes on the
 * `alerts` table (RLS scopes rows to the user's tenant; the filter is an
 * optimisation, not the security boundary). Payloads are treated only as a
 * "something changed" signal — the app re-fetches through the gateway so the
 * data shown is always the validated API shape.
 */
import { getSupabase } from '@/auth/supabase';
import { getConfig } from '@/config/env';
import { reportError } from '@/telemetry/errorReporter';

export type AlertChange = { alertId: string | null; kind: 'insert' | 'update' | 'delete' | 'unknown' };
type Listener = (c: AlertChange) => void;

/** In-process emitter used in mock mode and tests. */
export const mockRealtime = (() => {
  const listeners = new Set<Listener>();
  return {
    subscribe(l: Listener) {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    emit(c: AlertChange) {
      listeners.forEach((l) => l(c));
    },
    get size() {
      return listeners.size;
    },
  };
})();

const UUIDISH = /^[0-9a-zA-Z-]{1,64}$/;

export function subscribeAlertChanges(tenantId: string, onChange: Listener): () => void {
  if (getConfig().mock) return mockRealtime.subscribe(onChange);
  const sb = getSupabase();
  if (!sb || !UUIDISH.test(tenantId)) return () => undefined;
  const channel = sb
    .channel(`wm-alerts-${tenantId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'alerts', filter: `tenant_id=eq.${tenantId}` }, (payload) => {
      const row = (payload.new ?? payload.old) as { id?: unknown; alert_id?: unknown } | null;
      const id = typeof row?.alert_id === 'string' ? row.alert_id : typeof row?.id === 'string' ? row.id : null;
      const kind = payload.eventType === 'INSERT' ? 'insert' : payload.eventType === 'UPDATE' ? 'update' : payload.eventType === 'DELETE' ? 'delete' : 'unknown';
      onChange({ alertId: id, kind });
    })
    .subscribe((status, err) => {
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') reportError(err ?? new Error(`realtime ${status}`), { where: 'realtime.alerts' });
    });
  return () => {
    void sb.removeChannel(channel);
  };
}
