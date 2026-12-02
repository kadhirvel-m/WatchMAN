'use client';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { VideoOff } from 'lucide-react';
import { api } from '@/lib/api/client';
import { cn } from '@/lib/utils';

/** Only https storage URLs (Supabase signed URLs) or inline images from the gateway are rendered. */
function safeImageUrl(url: string | undefined): string | null {
  if (!url) return null;
  if (/^data:image\/(jpeg|png|webp|svg\+xml)[;,]/i.test(url)) return url;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Live frame via GET /cameras/{id}/snapshot (owning stream-gateway shard → snapshots bucket → 2-min
 * signed URL; camera:live_view, audited). Refreshes only while visible on screen and the tab is
 * focused, so a wall of cameras does not hammer the stream-gateway.
 */
export function LiveSnapshot({ cameraId, alt, intervalMs = 5000, className, paused = false }: { cameraId: string | null | undefined; alt: string; intervalMs?: number; className?: string; paused?: boolean }) {
  const t = useTranslations('cameras');
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const io = new IntersectionObserver(([e]) => setVisible(Boolean(e?.isIntersecting)), { rootMargin: '100px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  const snap = useQuery({
    queryKey: ['snapshot', cameraId],
    queryFn: () => api.cameraSnapshot(cameraId!),
    enabled: Boolean(cameraId) && visible,
    refetchInterval: () => (paused || typeof document === 'undefined' || document.visibilityState !== 'visible' ? false : intervalMs),
    retry: false,
    gcTime: 0,
  });
  const src = safeImageUrl(snap.data?.url);

  return (
    <div ref={ref} className={cn('relative aspect-video overflow-hidden rounded-md bg-black', className)}>
      {src && !failed && !snap.isError ? (
        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed snapshot URL
        <img src={src} alt={alt} className="media size-full object-cover" onError={() => setFailed(true)} onLoad={() => setFailed(false)} decoding="async" />
      ) : (
        <div className="grid size-full place-items-center text-neutral-200">
          <span className="flex flex-col items-center gap-1 text-xs">
            <VideoOff className="size-6" aria-hidden />
            {t('noSignal')}
          </span>
        </div>
      )}
    </div>
  );
}
