import { afterEach, describe, expect, it, vi } from 'vitest';
import { HLS_MIME, attachHls, chooseEngine, createRecovery, hlsConfig, isHlsUrl } from './hls';

/** A stand-in for the hls.js class: records calls and lets a test fire events. */
function fakeHls({ supported = true } = {}) {
  const instances: FakeInstance[] = [];
  class FakeInstance {
    static Events = { ERROR: 'hlsError', FRAG_BUFFERED: 'hlsFragBuffered' } as const;
    static isSupported = () => supported;
    handlers = new Map<string, (e: unknown, d: unknown) => void>();
    levels: unknown[] = [{}];
    calls: string[] = [];
    constructor(public config: Record<string, unknown>) {
      instances.push(this);
    }
    on(ev: string, fn: (e: unknown, d: unknown) => void) {
      this.handlers.set(ev, fn);
    }
    attachMedia() {
      this.calls.push('attachMedia');
    }
    loadSource(url: string) {
      this.calls.push(`loadSource:${url}`);
    }
    recoverMediaError() {
      this.calls.push('recoverMediaError');
    }
    swapAudioCodec() {
      this.calls.push('swapAudioCodec');
    }
    startLoad(pos: number) {
      this.calls.push(`startLoad:${pos}`);
    }
    destroy() {
      this.calls.push('destroy');
    }
    emit(ev: string, data: unknown) {
      this.handlers.get(ev)?.(ev, data);
    }
  }
  return { Hls: FakeInstance, instances, loadHls: () => Promise.resolve(FakeInstance as never) };
}

function video({ native = false } = {}) {
  const el = document.createElement('video');
  el.canPlayType = vi.fn((t: string) => (native && t === HLS_MIME ? 'maybe' : '')) as never;
  el.load = vi.fn();
  el.pause = vi.fn();
  return el;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const M3U8 = 'https://media.watchman.in/live/cam-1/index.m3u8?token=abc';
const MP4 = 'https://media.watchman.in/clips/c1.mp4?sig=x';

afterEach(() => {
  vi.useRealTimers();
});

describe('isHlsUrl / chooseEngine', () => {
  it('detects playlists by path, ignoring query and case', () => {
    expect(isHlsUrl(M3U8)).toBe(true);
    expect(isHlsUrl('https://x/a/INDEX.M3U8#t=2')).toBe(true);
    expect(isHlsUrl('/relative/live.m3u8')).toBe(true);
    expect(isHlsUrl(MP4)).toBe(false);
    expect(isHlsUrl('https://x/a.mp4?file=b.m3u8')).toBe(false);
    expect(isHlsUrl(null)).toBe(false);
    expect(isHlsUrl('')).toBe(false);
  });

  it('prefers hls.js, then native, and plays files directly', () => {
    expect(chooseEngine(MP4, { mse: true, native: true })).toBe('direct');
    expect(chooseEngine(M3U8, { mse: true, native: true })).toBe('hlsjs');
    expect(chooseEngine(M3U8, { mse: false, native: true })).toBe('native');
    expect(chooseEngine(M3U8, { mse: false, native: false })).toBe('unsupported');
  });
});

describe('hlsConfig', () => {
  it('tunes live for low latency and recorded playback for buffering', () => {
    const live = hlsConfig(true);
    const vod = hlsConfig(false);
    expect(live.lowLatencyMode).toBe(true);
    expect(vod.lowLatencyMode).toBe(false);
    expect(live.maxBufferLength!).toBeLessThan(vod.maxBufferLength!);
    expect(live.backBufferLength!).toBeLessThan(vod.backBufferLength!);
    expect(live.enableWorker).toBe(true);
  });

  it('never sends cookies to the media origin', () => {
    const xhr = { withCredentials: true } as XMLHttpRequest;
    hlsConfig(true).xhrSetup!(xhr, M3U8, {} as never);
    expect(xhr.withCredentials).toBe(false);
  });
});

describe('createRecovery', () => {
  it('recovers media errors in place, then swaps codec, then gives up', () => {
    const r = createRecovery({ maxMediaRecoveries: 2 });
    expect(r.next('mediaError')).toBe('recover-media');
    expect(r.next('mediaError')).toBe('swap-codec');
    expect(r.next('mediaError')).toBe('recover-media');
    expect(r.next('mediaError')).toBe('give-up');
  });

  it('reloads after network errors up to the budget', () => {
    const r = createRecovery({ maxNetworkReloads: 2 });
    expect(r.next('networkError')).toBe('reload');
    expect(r.next('networkError')).toBe('reload');
    expect(r.next('networkError')).toBe('give-up');
  });

  it('gives up at once on other fatal errors, and reset restores the budget', () => {
    const r = createRecovery({ maxNetworkReloads: 1 });
    expect(r.next('keySystemError')).toBe('give-up');
    expect(r.next('networkError')).toBe('reload');
    r.reset();
    expect(r.next('networkError')).toBe('reload');
  });
});

describe('attachHls', () => {
  it('plays files directly without loading hls.js, and reports element errors', () => {
    const el = video();
    const loadHls = vi.fn();
    const onFatal = vi.fn();
    const stop = attachHls(el, MP4, { loadHls, onFatal });
    expect(el.getAttribute('src')).toBe(MP4);
    expect(loadHls).not.toHaveBeenCalled();
    el.dispatchEvent(new Event('error'));
    expect(onFatal).toHaveBeenCalledWith('media');
    stop();
    expect(el.hasAttribute('src')).toBe(false);
    expect(el.load).toHaveBeenCalled();
    el.dispatchEvent(new Event('error'));
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it('attaches hls.js with the live config when MSE is available', async () => {
    const { instances, loadHls } = fakeHls();
    const el = video({ native: true });
    const stop = attachHls(el, M3U8, { live: true, loadHls });
    await flush();
    expect(instances).toHaveLength(1);
    expect(instances[0]!.config.lowLatencyMode).toBe(true);
    expect(instances[0]!.calls).toEqual(['attachMedia', `loadSource:${M3U8}`]);
    stop();
    expect(instances[0]!.calls).toContain('destroy');
    expect(el.hasAttribute('src')).toBe(false);
  });

  it('uses the native player where MSE is missing (iOS Safari)', async () => {
    const { instances, loadHls } = fakeHls({ supported: false });
    const el = video({ native: true });
    attachHls(el, M3U8, { loadHls });
    await flush();
    expect(instances).toHaveLength(0);
    expect(el.getAttribute('src')).toBe(M3U8);
  });

  it('reports unsupported when neither engine is available', async () => {
    const { loadHls } = fakeHls({ supported: false });
    const onFatal = vi.fn();
    attachHls(video(), M3U8, { loadHls, onFatal });
    await flush();
    expect(onFatal).toHaveBeenCalledWith('unsupported');
  });

  it('falls back to native HLS when the hls.js chunk fails to load', async () => {
    const el = video({ native: true });
    const onFatal = vi.fn();
    attachHls(el, M3U8, { loadHls: () => Promise.reject(new Error('chunk')), onFatal });
    await flush();
    expect(el.getAttribute('src')).toBe(M3U8);
    expect(onFatal).not.toHaveBeenCalled();

    const plain = video();
    attachHls(plain, M3U8, { loadHls: () => Promise.reject(new Error('chunk')), onFatal });
    await flush();
    expect(onFatal).toHaveBeenCalledWith('unsupported');
  });

  it('recovers fatal media errors and ignores non-fatal ones', async () => {
    const { Hls, instances, loadHls } = fakeHls();
    const onFatal = vi.fn();
    attachHls(video(), M3U8, { loadHls, onFatal });
    await flush();
    const h = instances[0]!;
    h.emit(Hls.Events.ERROR, { fatal: false, type: 'mediaError' });
    expect(h.calls).not.toContain('recoverMediaError');
    h.emit(Hls.Events.ERROR, { fatal: true, type: 'mediaError' });
    expect(h.calls.filter((c) => c === 'recoverMediaError')).toHaveLength(1);
    h.emit(Hls.Events.ERROR, { fatal: true, type: 'mediaError' });
    expect(h.calls).toContain('swapAudioCodec');
    h.emit(Hls.Events.ERROR, { fatal: true, type: 'mediaError' });
    h.emit(Hls.Events.ERROR, { fatal: true, type: 'mediaError' });
    expect(h.calls).toContain('destroy');
    expect(onFatal).toHaveBeenCalledWith('media');
  });

  it('reloads after network errors, resets the budget on progress, and gives up when exhausted', async () => {
    const { Hls, instances, loadHls } = fakeHls();
    const onFatal = vi.fn();
    attachHls(video(), M3U8, { loadHls, onFatal });
    await flush();
    vi.useFakeTimers();
    const h = instances[0]!;
    const netErr = () => h.emit(Hls.Events.ERROR, { fatal: true, type: 'networkError' });
    netErr();
    vi.advanceTimersByTime(1_000);
    expect(h.calls).toContain('startLoad:-1');
    netErr();
    netErr();
    h.emit(Hls.Events.FRAG_BUFFERED, {});
    netErr();
    netErr();
    netErr();
    expect(onFatal).not.toHaveBeenCalled();
    netErr();
    expect(onFatal).toHaveBeenCalledWith('network');
    expect(h.calls).toContain('destroy');
  });

  it('re-fetches the playlist when the manifest itself failed', async () => {
    const { Hls, instances, loadHls } = fakeHls();
    attachHls(video(), M3U8, { loadHls });
    await flush();
    vi.useFakeTimers();
    const h = instances[0]!;
    h.levels = [];
    h.emit(Hls.Events.ERROR, { fatal: true, type: 'networkError', details: 'manifestParsingError' });
    vi.advanceTimersByTime(1_000);
    expect(h.calls.filter((c) => c === `loadSource:${M3U8}`)).toHaveLength(2);
    expect(h.calls).not.toContain('startLoad:-1');
  });

  it('does nothing after teardown, even if the library resolves late', async () => {
    let resolve!: (v: unknown) => void;
    const { Hls, instances } = fakeHls();
    const onFatal = vi.fn();
    const stop = attachHls(video(), M3U8, { loadHls: () => new Promise((r) => (resolve = r)) as never, onFatal });
    stop();
    stop(); // idempotent
    resolve(Hls);
    await flush();
    expect(instances).toHaveLength(0);
    expect(onFatal).not.toHaveBeenCalled();
  });

  it('cancels a pending reload on teardown', async () => {
    const { Hls, instances, loadHls } = fakeHls();
    const stop = attachHls(video(), M3U8, { loadHls });
    await flush();
    vi.useFakeTimers();
    const h = instances[0]!;
    h.emit(Hls.Events.ERROR, { fatal: true, type: 'networkError' });
    stop();
    vi.advanceTimersByTime(5_000);
    expect(h.calls).not.toContain('startLoad:-1');
  });
});
