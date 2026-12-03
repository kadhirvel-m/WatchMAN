import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '@/test/render';
import { VideoPlayer, formatClock, type VideoMarker } from './video-player';

const MARKERS: VideoMarker[] = [
  { id: 'a', t: 5, label: 'Event start', severity: 'high' },
  { id: 'b', t: 13, label: 'Alert raised', severity: 'low' },
];

function setup() {
  renderWithProviders(<VideoPlayer simulate={{ kind: 'counter_overhead', seed: 'test', duration: 30 }} markers={MARKERS} label="Clip of: Tray out" />);
  const player = screen.getByTestId('video-player');
  const time = () => screen.getByTestId('player-time').textContent ?? '';
  return { player, time, key: (key: string, init: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(player, { key, ...init }) };
}

describe('VideoPlayer keyboard', () => {
  it('formats the clock', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(75.9)).toBe('01:15');
  });

  it('Space and K toggle playback', () => {
    const { player, key } = setup();
    expect(player).toHaveAttribute('data-playing', 'false');
    key(' ');
    expect(player).toHaveAttribute('data-playing', 'true');
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    key('k');
    expect(player).toHaveAttribute('data-playing', 'false');
  });

  it('arrow keys seek 5 s (1 s with Shift), Home/End jump to the ends, clamped to the clip', () => {
    const { time, key } = setup();
    key('ArrowRight');
    expect(time()).toContain('00:05');
    key('ArrowRight', { shiftKey: true });
    expect(time()).toContain('00:06');
    key('ArrowLeft');
    expect(time()).toContain('00:01');
    key('ArrowLeft');
    expect(time()).toContain('00:00');
    key('End');
    expect(time()).toMatch(/^00:30/);
    key('ArrowRight');
    expect(time()).toMatch(/^00:30/);
    key('Home');
    expect(time()).toMatch(/^00:00/);
  });

  it('comma and full stop step one frame and pause', () => {
    const { player, time, key } = setup();
    key(' ');
    key('.');
    expect(player).toHaveAttribute('data-playing', 'false');
    expect(time()).toContain('frame 1');
    key('.');
    expect(time()).toContain('frame 2');
    key(',');
    expect(time()).toContain('frame 1');
  });

  it('[ and ] change the playback speed within the allowed steps', () => {
    const { key } = setup();
    const speed = () => screen.getByTestId('player-speed').textContent;
    expect(speed()).toContain('1×');
    key(']');
    expect(speed()).toContain('1.5×');
    key(']');
    key(']');
    key(']');
    expect(speed()).toContain('4×');
    for (let i = 0; i < 8; i++) key('[');
    expect(speed()).toContain('0.25×');
    expect(screen.getByRole('status')).toHaveTextContent('Speed 0.25×');
  });

  it('M jumps to the next event marker, Shift+M to the previous', () => {
    const { time, key } = setup();
    key('m');
    expect(time()).toContain('00:05');
    key('m');
    expect(time()).toContain('00:13');
    key('M', { shiftKey: true });
    expect(time()).toContain('00:05');
  });

  it('markers are clickable and the scrub bar is an accessible slider', async () => {
    const user = userEvent.setup();
    const { time } = setup();
    await user.click(screen.getByRole('button', { name: 'Alert raised at 00:13' }));
    expect(time()).toContain('00:13');
    const slider = screen.getByRole('slider', { name: 'Seek' });
    expect(slider).toHaveAttribute('aria-valuenow', '13');
    expect(slider).toHaveAttribute('aria-valuemax', '30');
    expect(slider).toHaveAttribute('aria-valuetext', '00:13 of 00:30');
  });

  it('ignores shortcuts with modifier keys so browser and page shortcuts keep working', () => {
    const { player, key } = setup();
    key('k', { metaKey: true });
    key('f', { ctrlKey: true });
    expect(player).toHaveAttribute('data-playing', 'false');
  });

  it('shows the fallback and no transport when there is nothing to play', () => {
    renderWithProviders(<VideoPlayer label="No clip" fallback={<p>The video clip is not available</p>} />);
    expect(screen.getByText('The video clip is not available')).toBeInTheDocument();
    expect(screen.queryByTestId('player-toggle')).toBeNull();
  });
});
