import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { NuqsTestingAdapter, type UrlUpdateEvent } from 'nuqs/adapters/testing';
import { MESSAGES } from '@/messages';
import { DataGrid, gridColumnHelper, type GridColumnInfo } from './data-grid';
import { TooltipProvider } from './tooltip';

const en = MESSAGES.en;

const downloadCsv = vi.hoisted(() => vi.fn());
vi.mock('@/lib/csv', () => ({ downloadCsv }));

interface Row {
  id: string;
  name: string;
  status: 'online' | 'offline';
  fps: number;
}
const ROWS: Row[] = Array.from({ length: 23 }, (_, i) => ({ id: `c${i + 1}`, name: `Camera ${String(i + 1).padStart(2, '0')}`, status: i % 4 === 0 ? 'offline' : 'online', fps: 25 - i }));
const helper = gridColumnHelper<Row>();
const columns = [helper.accessor('name', { id: 'name' }), helper.accessor('status', { id: 'status', filterFn: 'inSet' }), helper.accessor('fps', { id: 'fps' })];
const info: Record<string, GridColumnInfo<Row>> = { name: { label: 'Camera', pinned: true }, status: { label: 'Status' }, fps: { label: 'FPS', align: 'end' } };

function setup(props: Partial<Parameters<typeof DataGrid<Row>>[0]> = {}, search = '', onUrlUpdate?: (e: UrlUpdateEvent) => void) {
  const user = userEvent.setup();
  render(
    <NextIntlClientProvider locale="en" messages={en} timeZone="Asia/Kolkata">
      <NuqsTestingAdapter searchParams={search} {...(onUrlUpdate ? { onUrlUpdate } : {})}>
        <TooltipProvider>
          <DataGrid
            data={ROWS}
            columns={columns}
            info={info}
            getRowId={(r) => r.id}
            label="Cameras"
            pageSize={10}
            csvName="cameras"
            facets={[{ columnId: 'status', label: 'Status', options: [{ value: 'online', label: 'Online' }, { value: 'offline', label: 'Offline' }] }]}
            {...props}
          />
        </TooltipProvider>
      </NuqsTestingAdapter>
    </NextIntlClientProvider>,
  );
  return user;
}
const rows = () => screen.getAllByTestId('grid-row');
const firstCell = (i = 0) => within(rows()[i]!).getAllByRole('cell')[0]!.textContent;

describe('DataGrid', () => {
  it('paginates and reports the row count', async () => {
    const user = setup();
    expect(rows()).toHaveLength(10);
    expect(screen.getByText('23 rows of 23')).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(firstCell()).toBe('Camera 11');
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeEnabled();
  });

  it('sorts by a column and exposes aria-sort', async () => {
    const user = setup();
    const header = screen.getByRole('columnheader', { name: /FPS/ });
    expect(header).toHaveAttribute('aria-sort', 'none');
    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'ascending');
    expect(firstCell()).toBe('Camera 23');
    await user.click(within(header).getByRole('button'));
    expect(header).toHaveAttribute('aria-sort', 'descending');
    expect(firstCell()).toBe('Camera 01');
  });

  it('searches across columns and shows a filtered empty state', async () => {
    const user = setup();
    await user.type(screen.getByRole('searchbox'), 'Camera 07');
    expect(rows()).toHaveLength(1);
    await user.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No rows match the search or filters.')).toBeInTheDocument();
  });

  it('filters with facet chips that can be removed', async () => {
    const user = setup();
    await user.click(screen.getAllByRole('button', { name: /Status/ })[0]!); // the toolbar filter (the header has a sort button too)
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'Offline' }));
    await user.keyboard('{Escape}');
    expect(screen.getByText('6 rows of 23')).toBeInTheDocument();
    const chips = screen.getByRole('list', { name: 'Active filters' });
    await user.click(within(chips).getByRole('button', { name: /Offline/ }));
    expect(screen.getByText('23 rows of 23')).toBeInTheDocument();
  });

  it('hides a column from the column menu but never a pinned one', async () => {
    const user = setup();
    await user.click(screen.getByRole('button', { name: 'Columns' }));
    expect(screen.queryByRole('menuitemcheckbox', { name: 'Camera' })).toBeNull();
    await user.click(await screen.findByRole('menuitemcheckbox', { name: 'FPS' }));
    expect(screen.queryByRole('columnheader', { name: /FPS/ })).toBeNull();
  });

  it('selects rows and offers bulk actions for the selection', async () => {
    const onBulk = vi.fn();
    const user = setup({ bulkActions: (selected, clear) => <button onClick={() => { onBulk(selected.map((r) => r.id)); clear(); }}>Reconnect</button> });
    await user.click(within(rows()[0]!).getByRole('checkbox', { name: 'Select row' }));
    await user.click(within(rows()[2]!).getByRole('checkbox', { name: 'Select row' }));
    const bar = screen.getByRole('toolbar', { name: 'Bulk actions' });
    expect(within(bar).getByText('2 selected')).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Reconnect' }));
    expect(onBulk).toHaveBeenCalledWith(['c1', 'c3']);
    expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Select all rows on this page' }));
    expect(screen.getByText('10 selected')).toBeInTheDocument();
  });

  it('switches density and exports the filtered rows as CSV', async () => {
    const user = setup();
    await user.click(screen.getByRole('radio', { name: 'Compact' }));
    expect(screen.getByRole('table', { name: 'Cameras' }).closest('[data-density]')).toHaveAttribute('data-density', 'compact');
    await user.type(screen.getByRole('searchbox'), 'Camera 0');
    await user.click(screen.getByRole('button', { name: 'Export CSV' }));
    expect(downloadCsv).toHaveBeenCalledTimes(1);
    const [file, data] = downloadCsv.mock.calls[0] as [string, (string | number)[][]];
    expect(file).toBe('cameras.csv');
    expect(data[0]).toEqual(['Camera', 'Status', 'FPS']);
    expect(data).toHaveLength(10); // header + Camera 01..09
  });

  it('restores a saved view from the URL and writes changes back to it', async () => {
    const updates: string[] = [];
    const user = setup({ urlKey: 'cams' }, '?cams.sort=-name&cams.f=status:offline&cams.d=compact', (e) => updates.push(e.queryString));
    expect(firstCell()).toBe('Camera 21');
    expect(screen.getByText('6 rows of 23')).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'Cameras' }).closest('[data-density]')).toHaveAttribute('data-density', 'compact');
    await user.type(screen.getByRole('searchbox'), '9');
    expect(updates.at(-1)).toContain('cams.q=9');
  });

  it('renders the virtual mode inside a fixed-height scroller', () => {
    setup({ mode: 'virtual', height: 200 });
    expect(screen.getByText('23 rows of 23')).toBeInTheDocument();
    expect(screen.queryByText(/Page 1 of/)).toBeNull();
  });
});
