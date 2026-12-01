'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ImageOff } from 'lucide-react';
import { resourceUrl } from '@/lib/api/client';

/** Plays the event clip; if it is unavailable (V10) falls back to the snapshot with a notice. */
export function ClipPlayer({ clipPath, snapshotPath, label }: { clipPath: string | null; snapshotPath: string | null; label: string }) {
  const t = useTranslations('alerts');
  const clip = resourceUrl(clipPath);
  const snap = resourceUrl(snapshotPath);
  const [clipFailed, setClipFailed] = useState(!clip);
  const [snapFailed, setSnapFailed] = useState(!snap);

  if (!clipFailed && clip) {
    return (
      <video
        src={clip}
        poster={snap ?? undefined}
        controls
        playsInline
        preload="metadata"
        className="aspect-video w-full rounded-md bg-black"
        aria-label={t('clipOf', { title: label })}
        onError={() => setClipFailed(true)}
      >
        <track kind="captions" />
      </video>
    );
  }
  return (
    <figure className="grid gap-2">
      {!snapFailed && snap ? (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated, dynamic snapshot from the BFF
        <img src={snap} alt={t('snapshotOf', { title: label })} className="media aspect-video w-full rounded-md bg-black object-contain" onError={() => setSnapFailed(true)} />
      ) : (
        <div className="grid aspect-video w-full place-items-center rounded-md bg-surface-2 text-muted-foreground">
          <ImageOff className="size-8" aria-hidden />
        </div>
      )}
      <figcaption className="px-1 text-xs text-muted-foreground" role="status">
        {t('clipUnavailable')}
      </figcaption>
    </figure>
  );
}
