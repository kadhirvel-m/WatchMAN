'use client';
/**
 * Live sessions for the cameras on screen (POST /cameras/{id}/live-sessions):
 *  - one session per visible, reachable camera (capped), renewed shortly before `expires_at`;
 *  - ended (DELETE …/live-sessions/{session_id}) when the camera leaves the screen, the tab is hidden, or on unmount;
 *  - when the gateway answers with a fallback (max viewers per DVR channel, bandwidth, offline — V03) or a stream URL
 *    this browser cannot play, the tile stays on refreshed snapshots and the reason is reported.
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { post } from '@/lib/api/client';
import { endLiveSession, type LiveSession } from '@/lib/api/platform';
import { isPlayableStream } from '@/features/monitor-shared/format';

export interface TileSession {
  sessionId: string;
  mode: LiveSession['mode'];
  /** Playable stream URL, or null when the tile must use snapshots. */
  url: string | null;
  snapshotUrl: string | null;
  fallback: NonNullable<LiveSession['fallback']['reason']> | 'unplayable' | null;
  viewers: number | null;
  expiresAt: number;
}

const subscribeVisibility = (cb: () => void) => {
  document.addEventListener('visibilitychange', cb);
  return () => document.removeEventListener('visibilitychange', cb);
};
export function usePageVisible() {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === 'visible', () => true);
}

export function useLiveSessions(cameraIds: readonly string[], { enabled = true, max = 16, quality = 'sub' as 'sub' | 'main' } = {}) {
  const visible = usePageVisible();
  const [sessions, setSessions] = useState<ReadonlyMap<string, TileSession>>(new Map());
  const [errors, setErrors] = useState(0);
  const live = useRef(new Map<string, TileSession>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const wanted = enabled && visible ? cameraIds.slice(0, max) : [];
  const key = wanted.join(',');

  useEffect(() => {
    const ids = key ? key.split(',') : [];
    const map = live.current;
    const tmap = timers.current;
    let cancelled = false;
    const publish = () => !cancelled && setSessions(new Map(map));
    const stop = (cam: string) => {
      const s = map.get(cam);
      clearTimeout(tmap.get(cam));
      tmap.delete(cam);
      map.delete(cam);
      if (s) void endLiveSession(cam, s.sessionId).catch(() => {});
    };
    const start = async (cam: string) => {
      try {
        const r = await post('/cameras/{id}/live-sessions', { params: { id: cam }, body: { mode: 'auto', quality } });
        if (cancelled) {
          void endLiveSession(cam, r.session_id).catch(() => {});
          return;
        }
        const playable = r.mode !== 'snapshot' && isPlayableStream(r.url);
        const prev = map.get(cam);
        if (prev && prev.sessionId !== r.session_id) void endLiveSession(cam, prev.sessionId).catch(() => {});
        const s: TileSession = {
          sessionId: r.session_id, mode: r.mode, url: playable ? r.url : null, snapshotUrl: r.fallback?.snapshot_url ?? null,
          fallback: r.fallback?.reason ?? (playable ? null : 'unplayable'), viewers: r.viewers ?? null, expiresAt: Date.parse(r.expires_at),
        };
        map.set(cam, s);
        publish();
        // renew 15 s before expiry (never sooner than 5 s from now)
        const wait = Math.max(5_000, s.expiresAt - Date.now() - 15_000);
        tmap.set(cam, setTimeout(() => void start(cam), wait));
      } catch {
        if (!cancelled) setErrors((n) => n + 1);
      }
    };
    for (const cam of [...map.keys()]) if (!ids.includes(cam)) stop(cam);
    for (const cam of ids) if (!map.has(cam)) void start(cam);
    publish();
    return () => {
      cancelled = true;
    };
  }, [key, quality]);

  // end everything on unmount
  useEffect(() => {
    const map = live.current;
    const tmap = timers.current;
    return () => {
      for (const [cam, s] of map) {
        clearTimeout(tmap.get(cam));
        void endLiveSession(cam, s.sessionId).catch(() => {});
      }
      map.clear();
      tmap.clear();
    };
  }, []);

  const list = [...sessions.values()];
  return {
    sessions,
    paused: enabled && !visible,
    active: list.length,
    streaming: list.filter((s) => s.url).length,
    maxViewers: list.filter((s) => s.fallback === 'max_viewers').length,
    errors,
  };
}
