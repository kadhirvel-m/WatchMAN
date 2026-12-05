/**
 * HLS playback for every browser.
 *
 * Safari (macOS/iOS) plays HLS natively; Chromium and Firefox need Media Source Extensions, which hls.js
 * (Apache-2.0, pinned in package.json) provides. The library is ~150 kB, so it is loaded lazily with a
 * dynamic import the first time an HLS URL is attached — pages without video never download it.
 *
 * Engine choice: hls.js when MSE is available (consistent low-latency tuning and error recovery), else the
 * native player when the browser says it can play `application/vnd.apple.mpegurl`, else nothing — callers
 * then show their snapshot fallback. Non-HLS URLs (MP4 clips) always use the plain <video src>.
 *
 * CSP: segments and playlists are fetched with XHR from the signed media origins (WM_MEDIA_ORIGINS are in
 * connect-src and media-src), MSE attaches a blob: URL (media-src blob:), and the transmux worker is a blob:
 * worker (worker-src 'self' blob:). Nothing here widens the policy.
 */
import type Hls from 'hls.js';
import type { ErrorData, HlsConfig } from 'hls.js';

export const HLS_MIME = 'application/vnd.apple.mpegurl';

/** True for an .m3u8 playlist URL (query string and fragment ignored). */
export function isHlsUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return /\.m3u8$/i.test(new URL(url, 'https://x.invalid').pathname);
  } catch {
    return false;
  }
}

export type HlsEngine = 'direct' | 'hlsjs' | 'native' | 'unsupported';

/** Which engine plays `url` given what the browser supports. */
export function chooseEngine(url: string, caps: { mse: boolean; native: boolean }): HlsEngine {
  if (!isHlsUrl(url)) return 'direct';
  if (caps.mse) return 'hlsjs';
  if (caps.native) return 'native';
  return 'unsupported';
}

/** hls.js settings: live streams stay close to the edge with a small buffer; recorded playback buffers more. */
export function hlsConfig(live: boolean): Partial<HlsConfig> {
  return {
    enableWorker: true,
    lowLatencyMode: live,
    backBufferLength: live ? 10 : 30,
    maxBufferLength: live ? 8 : 30,
    maxMaxBufferLength: live ? 16 : 60,
    liveSyncDurationCount: 2,
    liveMaxLatencyDurationCount: 6,
    maxLiveSyncPlaybackRate: live ? 1.2 : 1,
    // Signed URLs carry their own token; never send cookies to the media origin.
    xhrSetup: (xhr: XMLHttpRequest) => {
      xhr.withCredentials = false;
    },
    manifestLoadPolicy: {
      default: { maxTimeToFirstByteMs: 8_000, maxLoadTimeMs: 15_000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 3, retryDelayMs: 1_000, maxRetryDelayMs: 8_000 } },
    },
    fragLoadPolicy: {
      default: { maxTimeToFirstByteMs: 8_000, maxLoadTimeMs: 20_000, timeoutRetry: { maxNumRetry: 4, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 6, retryDelayMs: 1_000, maxRetryDelayMs: 8_000 } },
    },
  };
}

export type RecoveryAction = 'recover-media' | 'swap-codec' | 'reload' | 'give-up';

/**
 * Fatal-error policy (hls.js recommended sequence): a media error is first recovered in place, then retried
 * with the audio codec swapped; a network error reloads the playlist a few times (a signed URL can blip
 * while a stream-gateway shard restarts); anything else, or running out of attempts, gives up so the caller
 * can show the snapshot fallback.
 */
export function createRecovery({ maxMediaRecoveries = 2, maxNetworkReloads = 3 } = {}) {
  let media = 0;
  let network = 0;
  return {
    next(type: 'mediaError' | 'networkError' | 'muxError' | 'keySystemError' | 'otherError' | string): RecoveryAction {
      if (type === 'mediaError') {
        media += 1;
        if (media === 1) return 'recover-media';
        if (media === 2) return 'swap-codec';
        return media <= maxMediaRecoveries + 1 ? 'recover-media' : 'give-up';
      }
      if (type === 'networkError') {
        network += 1;
        return network <= maxNetworkReloads ? 'reload' : 'give-up';
      }
      return 'give-up';
    },
    /** Playback progressed again: later blips get a fresh budget. */
    reset() {
      media = 0;
      network = 0;
    },
  };
}

export interface AttachOptions {
  live?: boolean;
  /** Called once when the stream cannot be played (unsupported browser, or recovery exhausted). */
  onFatal?: (reason: 'unsupported' | 'network' | 'media' | 'other') => void;
  /** Test seam: resolves the hls.js constructor (defaults to the lazy dynamic import). */
  loadHls?: () => Promise<typeof Hls>;
}

let hlsModule: Promise<typeof Hls> | null = null;
/** Lazily imports hls.js once per page (the chunk is split out by the bundler). */
export function loadHlsJs(): Promise<typeof Hls> {
  hlsModule ??= import('hls.js').then((m) => m.default);
  return hlsModule;
}

/**
 * Plays `url` in `video` with the right engine and returns a teardown that stops loading, detaches MSE and
 * releases the decoder. Safe to call teardown more than once or before the library finished loading.
 */
export function attachHls(video: HTMLVideoElement, url: string, opts: AttachOptions = {}): () => void {
  let disposed = false;
  let hls: Hls | null = null;
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  const fail = (reason: 'unsupported' | 'network' | 'media' | 'other') => {
    if (!disposed) opts.onFatal?.(reason);
  };
  const native = Boolean(video.canPlayType?.(HLS_MIME));
  // The element reports errors itself when it plays the URL directly (MP4, or native HLS).
  const onElementError = () => fail('media');
  const playDirect = () => {
    video.addEventListener('error', onElementError);
    video.src = url;
  };

  if (!isHlsUrl(url)) {
    playDirect();
    return () => {
      disposed = true;
      video.removeEventListener('error', onElementError);
      clearSource(video);
    };
  }

  void (opts.loadHls ?? loadHlsJs)()
    .then((HlsCtor) => {
      if (disposed) return;
      const engine = chooseEngine(url, { mse: HlsCtor.isSupported(), native });
      if (engine === 'native') {
        playDirect();
        return;
      }
      if (engine !== 'hlsjs') {
        fail('unsupported');
        return;
      }
      const recovery = createRecovery();
      const instance = new HlsCtor(hlsConfig(opts.live ?? false));
      hls = instance;
      instance.on(HlsCtor.Events.ERROR, (_e: unknown, data: ErrorData) => {
        if (!data.fatal || disposed) return;
        const action = recovery.next(data.type);
        if (action === 'recover-media') instance.recoverMediaError();
        else if (action === 'swap-codec') {
          instance.swapAudioCodec();
          instance.recoverMediaError();
        } else if (action === 'reload') {
          clearTimeout(reloadTimer);
          reloadTimer = setTimeout(() => {
            if (disposed) return;
            // No playlist parsed yet (manifest failed): fetch it again; otherwise resume segment loading.
            if (instance.levels.length === 0) instance.loadSource(url);
            else instance.startLoad(-1);
          }, 1_000);
        } else {
          instance.destroy();
          hls = null;
          fail(data.type === 'networkError' ? 'network' : data.type === 'mediaError' ? 'media' : 'other');
        }
      });
      instance.on(HlsCtor.Events.FRAG_BUFFERED, () => recovery.reset());
      instance.attachMedia(video);
      instance.loadSource(url);
    })
    .catch(() => {
      // The chunk failed to load (offline, blocked): fall back to native HLS where the browser has it.
      if (disposed) return;
      if (native) playDirect();
      else fail('unsupported');
    });

  return () => {
    disposed = true;
    clearTimeout(reloadTimer);
    video.removeEventListener('error', onElementError);
    if (hls) {
      hls.destroy();
      hls = null;
    }
    clearSource(video);
  };
}

function clearSource(video: HTMLVideoElement) {
  try {
    video.pause();
  } catch {
    /* jsdom / detached element */
  }
  video.removeAttribute('src');
  try {
    video.load(); // releases the network connection and decoder
  } catch {
    /* jsdom */
  }
}
