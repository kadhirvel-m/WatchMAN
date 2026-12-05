import { describe, expect, it } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { applyOrder, moveItem } from '@/components/wm/live-wall';
import { renderWithProviders } from '@/test/render';
import { server } from '@/test/msw';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { LiveView } from './live-view';

// The mock snapshot endpoint is contract-checked; keep the wall on its placeholder grid in unit tests.
const noSnapshots = () => server.use(http.get('*/api/v1/cameras/:id/snapshot', () => HttpResponse.json({ title: 'camera_unavailable', status: 503 }, { status: 503 })));

describe('wall order helpers', () => {
  it('applies a saved order and keeps unknown cameras at the end in their natural order', () => {
    const cams = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }];
    expect(applyOrder(cams, ['c', 'a']).map((c) => c.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(applyOrder(cams, []).map((c) => c.id)).toEqual(['a', 'b', 'c', 'd']);
  });
  it('moves an item', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
  });
});

describe('Live wall', () => {
  it('shows nine tiles by default with status overlays, alert chips and the snapshot-mode notice', async () => {
    noSnapshots();
    renderWithProviders(<LiveView />);
    expect(screen.getByRole('heading', { level: 1, name: 'Live wall' })).toBeInTheDocument();
    expect(screen.getByTestId('snapshot-mode-chip')).toHaveTextContent('Live preview — snapshot mode');
    const tiles = await screen.findAllByTestId('wall-tile');
    expect(tiles).toHaveLength(9);
    expect(screen.getByText('16 of 16 cameras')).toBeInTheDocument();
    expect(screen.getByTestId('live-wall-grid')).toHaveAttribute('data-layout', '9');
    await waitFor(() => expect(document.querySelector('[data-state="offline"]')).not.toBeNull());
    expect(screen.getByText('1 / 2')).toBeInTheDocument();
  });

  it('switches layout, pages and filters to cameras with issues', async () => {
    noSnapshots();
    const user = userEvent.setup();
    // several URL-state updates in a row: keep them like a real router would
    renderWithProviders(<NuqsTestingAdapter hasMemory><LiveView /></NuqsTestingAdapter>);
    await screen.findAllByTestId('wall-tile');
    await user.click(within(screen.getByRole('radiogroup', { name: 'Wall layout' })).getByRole('radio', { name: '4' }));
    await waitFor(() => expect(screen.getAllByTestId('wall-tile')).toHaveLength(4));
    await user.click(screen.getByRole('button', { name: 'Next cameras' }));
    expect(screen.getByText('2 / 4')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: /Issues/ }));
    await waitFor(() => expect(screen.getAllByTestId('wall-tile')).toHaveLength(3));
    expect(screen.getByText('3 of 16 cameras')).toBeInTheDocument();
  });

  it('rearranges tiles from the keyboard and announces the move', async () => {
    noSnapshots();
    const user = userEvent.setup();
    renderWithProviders(<LiveView />);
    const tiles = await screen.findAllByTestId('wall-tile');
    const firstName = tiles[0]!.getAttribute('aria-label');
    tiles[0]!.focus();
    await user.keyboard('{Alt>}{ArrowRight}{/Alt}');
    await waitFor(() => expect(screen.getAllByTestId('wall-tile')[1]).toHaveAttribute('aria-label', firstName));
    expect(screen.getByRole('button', { name: 'Reset order' })).toBeInTheDocument();
  });

  it('shows an empty state with a way out when the search matches nothing', async () => {
    noSnapshots();
    const user = userEvent.setup();
    renderWithProviders(<LiveView />);
    await screen.findAllByTestId('wall-tile');
    await user.type(screen.getByRole('searchbox', { name: 'Find a camera…' }), 'zzzz');
    expect(await screen.findByText('No cameras match these filters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(screen.getAllByTestId('wall-tile')).toHaveLength(9));
  });
});
