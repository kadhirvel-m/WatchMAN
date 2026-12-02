import { describe, expect, it } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ZoneEditorPage } from './zone-editor';
import { renderWithProviders } from '@/test/render';
import { getTestDb } from '@/test/msw';

const CAM = '00000000-0000-4000-8005-000000000002';

function stubCanvasRect() {
  const svg = screen.getByTestId('zone-canvas');
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
  return svg;
}

describe('Zone editor', () => {
  it('draws a polygon, supports undo/redo and saves a new version', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ZoneEditorPage cameraId={CAM} />);
    await screen.findByTestId('zone-list');
    const svg = stubCanvasRect();
    await user.click(screen.getByTestId('draw-mode'));
    for (const [x, y] of [[100, 100], [400, 100], [400, 400], [100, 400]]) fireEvent.pointerDown(svg, { clientX: x, clientY: y });
    await user.click(screen.getByTestId('finish-zone'));
    const list = screen.getByTestId('zone-list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(3);
    expect(within(list).getByDisplayValue('Zone 3')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Undo/ }));
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(within(screen.getByTestId('zone-list')).getAllByRole('listitem')).toHaveLength(3);

    await user.click(screen.getByTestId('save-zones'));
    await waitFor(() => expect(getTestDb().zones.filter((z) => z.camera_id === CAM)).toHaveLength(3));
    expect(getTestDb().configVersions.some((v) => v.entity_type === 'zones' && v.operation === 'INSERT' && (v.snapshot as { name?: string }).name === 'Zone 3')).toBe(true);
  });

  it('blocks saving invalid (self-intersecting) zones and explains why', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ZoneEditorPage cameraId={CAM} />);
    await screen.findByTestId('zone-list');
    const svg = stubCanvasRect();
    await user.click(screen.getByTestId('draw-mode'));
    for (const [x, y] of [[100, 100], [400, 400], [400, 100], [100, 400]]) fireEvent.pointerDown(svg, { clientX: x, clientY: y });
    await user.click(screen.getByTestId('finish-zone'));
    expect(await screen.findByText(/Edges cross each other/)).toBeInTheDocument();
    expect(screen.getByTestId('save-zones')).toBeDisabled();
  });

  it('moves a selected vertex with the keyboard (dragging alternative, WCAG 2.5.7)', async () => {
    const user = userEvent.setup();
    renderWithProviders(<ZoneEditorPage cameraId={CAM} />);
    await screen.findByTestId('zone-list');
    stubCanvasRect();
    await user.click(screen.getByDisplayValue('Counter top'));
    const vertex = await screen.findByRole('button', { name: /Counter top, corner 1 at 20% across/ });
    vertex.focus();
    await user.keyboard('{ArrowRight}');
    expect(await screen.findByRole('button', { name: /Counter top, corner 1 at 21% across/ })).toBeInTheDocument();
    expect(screen.getByTestId('save-zones')).toBeEnabled();
  });
});
