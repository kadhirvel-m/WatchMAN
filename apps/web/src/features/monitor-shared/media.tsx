'use client';
import { useState, type ImgHTMLAttributes } from 'react';
import { ImageOff } from 'lucide-react';
import { cn } from '@/lib/utils';
import { safeMediaUrl } from './format';

/**
 * Short-lived signed (or inline mock) snapshot. next/image cannot optimise signed URLs that expire in minutes, so
 * this is a plain <img> that only accepts https / data:image sources and shows a calm placeholder when it fails.
 */
export function SignedImg({ src, alt, className, fallbackLabel, ...rest }: Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & { src: string | null | undefined; alt: string; fallbackLabel?: string }) {
  const safe = safeMediaUrl(src);
  const [failed, setFailed] = useState(false);
  if (!safe || failed) {
    return (
      <div className={cn('grid place-items-center bg-video text-white/60', className)} role={fallbackLabel ? 'img' : undefined} aria-label={fallbackLabel}>
        <ImageOff className="size-6" aria-hidden />
      </div>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- short-lived signed snapshot URL (see above)
  return <img src={safe} alt={alt} className={className} onError={() => setFailed(true)} {...rest} />;
}
