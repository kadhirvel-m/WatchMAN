'use client';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { VideoOff } from 'lucide-react';
import { resourceUrl } from '@/lib/api/client';
import { cn } from '@/lib/utils';

/**
 * Periodically refreshed JPEG snapshot. Refreshes only while visible on screen and the
 * tab is focused, so a wall of cameras does not hammer the stream-gateway.
 */
export function LiveSnapshot({ path, alt, intervalMs = 5000, className, paused = false }: { path: string | null; alt: string; intervalMs?: number; className?: string; paused?: boolean }) {
  const t = useTranslations('cameras');
  const ref = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState(() => Date.now());
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);
  const base = resourceUrl(path);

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

  useEffect(() => {
    if (!visible || paused || !base) return;
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') setTick(Date.now());
    }, intervalMs);
    return () => clearInterval(id);
  }, [visible, paused, base, intervalMs]);

  return (
    <div ref={ref} className={cn('relative aspect-video overflow-hidden rounded-md bg-black', className)}>
      {base && !failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated, constantly changing snapshot
        <img
          src={`${base}?t=${tick}`}
          alt={alt}
          className="media size-full object-cover"
          onError={() => setFailed(true)}
          onLoad={() => setFailed(false)}
          decoding="async"
        />
      ) : (
        <div className="grid size-full place-items-center text-muted-foreground">
          <span className="flex flex-col items-center gap-1 text-xs">
            <VideoOff className="size-6" aria-hidden />
            {t('noSignal')}
          </span>
        </div>
      )}
    </div>
  );
}
