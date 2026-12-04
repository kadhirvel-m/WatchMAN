import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '@/test/render';
import type { AttachOptions } from '@/lib/media/hls';

const attached: { url: string; opts: AttachOptions; teardown: ReturnType<typeof vi.fn> }[] = [];
vi.mock('@/lib/media/hls', () => ({
  attachHls: (_el: HTMLVideoElement, url: string, opts: AttachOptions) => {
    const teardown = vi.fn();
    attached.push({ url, opts, teardown });
    return teardown;
  },
}));

const { HlsVideo } = await import('./hls-video');
const { CameraTile } = await import('./camera-tile');

const A = 'https://media.watchman.in/live/a/index.m3u8?t=1';
const B = 'https://media.watchman.in/live/b/index.m3u8?t=1';

beforeEach(() => {
  attached.length = 0;
});

describe('HlsVideo', () => {
  it('attaches the source with the live flag and tears down on source change and unmount', () => {
    const { rerender, unmount } = renderWithProviders(<HlsVideo src={A} live aria-label="cam" />);
    expect(screen.getByTestId('hls-video')).toBeInTheDocument();
    expect(attached).toHaveLength(1);
    expect(attached[0]!.url).toBe(A);
    expect(attached[0]!.opts.live).toBe(true);

    rerender(<HlsVideo src={B} live aria-label="cam" />);
    expect(attached[0]!.teardown).toHaveBeenCalledTimes(1);
    expect(attached.at(-1)!.url).toBe(B);

    unmount();
    expect(attached.at(-1)!.teardown).toHaveBeenCalled();
  });

  it('shows the fallback once the stream cannot play, and tries again for a new source', () => {
    const onFatal = vi.fn();
    const { rerender } = renderWithProviders(<HlsVideo src={A} fallback={<p>snapshot</p>} onFatal={onFatal} />);
    act(() => attached[0]!.opts.onFatal!('network'));
    expect(screen.getByText('snapshot')).toBeInTheDocument();
    expect(screen.queryByTestId('hls-video')).not.toBeInTheDocument();
    expect(onFatal).toHaveBeenCalledWith('network');

    rerender(<HlsVideo src={B} fallback={<p>snapshot</p>} onFatal={onFatal} />);
    expect(screen.getByTestId('hls-video')).toBeInTheDocument();
  });
});

describe('CameraTile live stream', () => {
  const cam = { id: 'cam-1', name: 'Showroom', status: 'online', status_reason: null, kind: 'entrance', channel: 1, last_frame_at: null } as const;

  it('plays the stream with a LIVE chip and falls back to the snapshot on failure', () => {
    renderWithProviders(<CameraTile camera={cam} streamUrl={A} snapshotUrl="https://media.watchman.in/snap.jpg" mode="snapshot" />);
    const v = screen.getByTestId('hls-video');
    expect(v).toHaveProperty('muted', true);
    expect(screen.getByText('LIVE')).toBeInTheDocument();

    act(() => attached[0]!.opts.onFatal!('media'));
    expect(screen.queryByTestId('hls-video')).not.toBeInTheDocument();
    expect(document.querySelector('img')).toHaveAttribute('src', 'https://media.watchman.in/snap.jpg');
    expect(screen.queryByText('LIVE')).not.toBeInTheDocument();
  });

  it('never streams an offline camera', () => {
    renderWithProviders(<CameraTile camera={{ ...cam, status: 'offline' }} streamUrl={A} />);
    expect(screen.queryByTestId('hls-video')).not.toBeInTheDocument();
    expect(attached).toHaveLength(0);
  });
});
