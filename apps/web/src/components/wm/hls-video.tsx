'use client';
import { useEffect, useRef, useState, type ReactNode, type Ref, type VideoHTMLAttributes } from 'react';
import { attachHls } from '@/lib/media/hls';

export type HlsFatalReason = 'unsupported' | 'network' | 'media' | 'other';

/**
 * Attaches `src` to the video element behind `ref` (hls.js, native HLS or a plain file URL — see lib/media/hls)
 * and tears it down when `src` changes or the component unmounts. Returns the fatal reason once the stream
 * cannot be played, so the caller can switch to its snapshot fallback; it clears when `src` changes.
 */
export function useHlsSource(ref: React.RefObject<HTMLVideoElement | null>, src: string | null | undefined, { live = false, onFatal }: { live?: boolean; onFatal?: (r: HlsFatalReason) => void } = {}) {
  const [failed, setFailed] = useState<{ src: string; reason: HlsFatalReason } | null>(null);
  const onFatalRef = useRef(onFatal);
  useEffect(() => {
    onFatalRef.current = onFatal;
  }, [onFatal]);
  useEffect(() => {
    const el = ref.current;
    if (!src || !el) return;
    return attachHls(el, src, {
      live,
      onFatal: (reason) => {
        setFailed({ src, reason });
        onFatalRef.current?.(reason);
      },
    });
  }, [ref, src, live]);
  return failed && failed.src === src ? failed.reason : null;
}

type HlsVideoProps = Omit<VideoHTMLAttributes<HTMLVideoElement>, 'src'> & {
  src: string;
  /** Live edge tuning (low-latency mode, small buffer). */
  live?: boolean;
  /** Rendered instead of the video when the stream cannot be played (e.g. the latest snapshot). */
  fallback?: ReactNode;
  onFatal?: (reason: HlsFatalReason) => void;
  ref?: Ref<HTMLVideoElement>;
};

/** A <video> that plays HLS in every browser, with a snapshot fallback when it cannot. */
export function HlsVideo({ src, live, fallback = null, onFatal, ref, ...rest }: HlsVideoProps) {
  const inner = useRef<HTMLVideoElement>(null);
  const failed = useHlsSource(inner, src, { live, onFatal });
  if (failed) return <>{fallback}</>;
  return (
    <video
      data-testid="hls-video"
      {...rest}
      ref={(el) => {
        inner.current = el;
        if (typeof ref === 'function') ref(el);
        else if (ref) ref.current = el;
      }}
    />
  );
}
