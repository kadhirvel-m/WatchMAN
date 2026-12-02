'use client';
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isMockMode } from '@/lib/env';
import { getSupabaseBrowser } from '@/lib/supabase/browser';
import { api } from '@/lib/api/client';
import type { Alert } from '@/lib/api/types';

/** Minimal alert payload for the live toast (camera name is resolved by the caller from camera_id). */
export interface LiveAlert {
  id: string;
  severity: string;
  title: unknown;
  camera_id: string | null;
}

export type LiveStatus = 'connecting' | 'live' | 'polling' | 'offline';
const POLL_MS = 20_000;

/**
 * Live alerts + camera health. Real mode: Supabase Realtime (postgres_changes, RLS-scoped
 * to the user's JWT). Mock mode or Realtime failure: polling fallback so the UI keeps updating.
 */
export function useLiveUpdates(tenantId: string | null, onAlert: (a: LiveAlert) => void, enabled = true): LiveStatus {
  const qc = useQueryClient();
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const onAlertRef = useRef(onAlert);
  useEffect(() => {
    onAlertRef.current = onAlert;
  }, [onAlert]);

  useEffect(() => {
    if (!tenantId || !enabled) return;
    let cancelled = false;
    const seen = new Set<string>();
    let primed = false;
    let timer: ReturnType<typeof setInterval> | undefined;

    const poll = async () => {
      try {
        const page = await api.alerts({ status: 'open', limit: 10 });
        if (cancelled) return;
        for (const a of page.items) {
          if (!a.id) continue;
          if (primed && !seen.has(a.id)) onAlertRef.current({ id: a.id, severity: a.severity ?? 'info', title: a.title, camera_id: a.camera_id ?? null });
          seen.add(a.id);
        }
        primed = true;
        setStatus(navigator.onLine ? 'polling' : 'offline');
        void qc.invalidateQueries({ queryKey: ['cameras'] });
      } catch {
        if (!cancelled) setStatus('offline');
      }
    };
    const startPolling = () => {
      void poll();
      timer = setInterval(poll, POLL_MS);
    };

    const supabase = isMockMode ? null : getSupabaseBrowser();
    if (!supabase) {
      startPolling();
      return () => {
        cancelled = true;
        if (timer) clearInterval(timer);
      };
    }
    const channel = supabase
      .channel(`tenant:${tenantId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'alerts', filter: `tenant_id=eq.${tenantId}` }, (payload) => {
        const a = payload.new as Partial<Alert>;
        if (a.id && a.severity) onAlertRef.current({ id: a.id, severity: a.severity, title: a.title ?? null, camera_id: a.camera_id ?? null });
        void qc.invalidateQueries({ queryKey: ['alerts'] });
        void qc.invalidateQueries({ queryKey: ['dashboard'] });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'camera_health', filter: `tenant_id=eq.${tenantId}` }, () => {
        void qc.invalidateQueries({ queryKey: ['cameras'] });
        void qc.invalidateQueries({ queryKey: ['dashboard'] });
      })
      .subscribe((s) => {
        if (cancelled) return;
        if (s === 'SUBSCRIBED') {
          setStatus('live');
          if (timer) clearInterval(timer);
          timer = undefined;
        } else if ((s === 'CHANNEL_ERROR' || s === 'TIMED_OUT' || s === 'CLOSED') && !timer) {
          startPolling();
        }
      });
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      void supabase.removeChannel(channel);
    };
  }, [tenantId, enabled, qc]);

  return status;
}
