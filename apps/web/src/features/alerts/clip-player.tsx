'use client';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { ImageOff } from 'lucide-react';
import { api } from '@/lib/api/client';
import { HlsVideo } from '@/components/wm/hls-video';

/**
 * Plays the event clip from a short-lived signed URL (GET /clips/{id}/url, audited) — MP4 directly, HLS through
 * hls.js or the native player. If the clip is
 * missing, purged or not in the DVR buffer (V10), falls back to the alert snapshot
 * (GET /alerts/{id}/snapshot-url, signed, audited) with a notice.
 */
export function ClipPlayer({ clipId, label, snapshotUrl }: { clipId: string | null | undefined; label: string; snapshotUrl?: string | null | undefined }) {
  const t = useTranslations('alerts');
  const [failed, setFailed] = useState(false);
  const clip = useQuery({ queryKey: ['clip-url', clipId], queryFn: () => api.clipUrl(clipId!), enabled: Boolean(clipId), retry: false, staleTime: 60_000 });
  let src: string | null = null;
  try {
    src = clip.data && new URL(clip.data.url).protocol === 'https:' ? clip.data.url : null;
  } catch {
    src = null;
  }

  if (src && !failed) {
    return (
      <HlsVideo src={src} controls playsInline preload="metadata" className="aspect-video w-full rounded-md bg-black" aria-label={t('clipOf', { title: label })} onFatal={() => setFailed(true)}>
        <track kind="captions" />
      </HlsVideo>
    );
  }
  const still = safeImageUrl(snapshotUrl);
  return (
    <figure className="grid gap-2">
      {still ? (
        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed snapshot URL
        <img src={still} alt={t('snapshotOf', { title: label })} className="aspect-video w-full rounded-md bg-black object-contain" data-testid="alert-snapshot" />
      ) : (
        <div className="grid aspect-video w-full place-items-center rounded-md bg-surface-2 text-muted-foreground">
          <ImageOff className="size-8" aria-hidden />
        </div>
      )}
      <figcaption className="px-1 text-xs text-muted-foreground" role="status">
        {clipId && clip.isPending ? t('clipLoading') : t('clipUnavailable')}
      </figcaption>
    </figure>
  );
}

/** https signed URLs, or inline images (mock mode). */
function safeImageUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^data:image\/(svg\+xml|jpeg|png|webp)[;,]/.test(url)) return url;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}
