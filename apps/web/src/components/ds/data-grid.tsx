'use client';
import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { parseAsString, useQueryStates } from 'nuqs';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  columnFilteringFeature,
  columnVisibilityFeature,
  createColumnHelper,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  filterFn_includesString,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSelectionFeature,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_basic,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
  useTable,
  type ColumnDef,
  type FilterFn,
  type Row,
  type RowData,
  type RowSelectionState,
} from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Columns3, Download, ListFilter, Rows3, Rows4, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { downloadCsv } from '@/lib/csv';
import { Button, IconButton } from './button';
import { Checkbox } from './controls';
import { Input } from './input';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuTrigger } from './menu';
import { EmptyState, ErrorState, Skeleton } from './states';
import { SegmentedControl } from './tabs';
import { Table, TableScroll, TBody, Td, Th, THead, Tr } from './table';

/*
 * DataGrid — TanStack Table v9 with the features this product needs registered once:
 * sort, global search, faceted filter chips, column visibility, row selection + bulk bar,
 * pagination or virtual scroll, density, CSV export, and a shareable "saved view" in the URL.
 */
/** Facet filter: keeps rows whose (scalar) cell value is one of the selected options. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- registry entry shared by every grid
const inSet: FilterFn<any, any> = (row, columnId, selected: unknown) => !Array.isArray(selected) || selected.length === 0 || selected.includes(String(row.getValue(columnId)));

export const gridFeatures = tableFeatures({
  rowSortingFeature,
  columnFilteringFeature,
  globalFilteringFeature,
  columnVisibilityFeature,
  rowSelectionFeature,
  rowPaginationFeature,
  sortedRowModel: createSortedRowModel(),
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, text: sortFn_text, datetime: sortFn_datetime, basic: sortFn_basic },
  filterFns: { includesString: filterFn_includesString, inSet },
});
export type GridFeatures = typeof gridFeatures;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- column value types vary per column
export type GridColumn<T extends RowData> = ColumnDef<GridFeatures, T, any>;
export const gridColumnHelper = <T extends RowData>() => createColumnHelper<GridFeatures, T>();

export interface GridColumnInfo<T> {
  /** Human label (column menu, CSV header, sort button name). */
  label: string;
  align?: 'start' | 'end';
  /** CSV cell; defaults to the accessor value. */
  csv?: (row: T) => string | number | null | undefined;
  /** Cannot be hidden from the column menu. */
  pinned?: boolean;
  className?: string;
}

export interface GridFacet {
  columnId: string;
  label: string;
  options: { value: string; label: string; icon?: ReactNode }[];
}

export type GridDensity = 'compact' | 'comfortable';

export interface GridView {
  q: string;
  /** "column" asc, "-column" desc, "" none */
  sort: string;
  filters: Record<string, string[]>;
  hidden: string[];
  density: GridDensity;
  page: number;
}

const encodeFilters = (f: Record<string, string[]>) =>
  Object.entries(f)
    .filter(([, v]) => v.length)
    .map(([k, v]) => `${k}:${v.join('|')}`)
    .join(';');
const decodeFilters = (s: string): Record<string, string[]> =>
  Object.fromEntries(
    s
      .split(';')
      .map((p) => p.split(':'))
      .filter((p): p is [string, string] => p.length === 2 && Boolean(p[0]) && Boolean(p[1]))
      .map(([k, v]) => [k, v.split('|').filter(Boolean)]),
  );

export interface DataGridProps<T extends RowData> {
  data: readonly T[];
  columns: GridColumn<T>[];
  /** Per-column presentation, keyed by column id. */
  info: Record<string, GridColumnInfo<T>>;
  getRowId: (row: T) => string;
  /** Accessible name of the table. */
  label: string;
  facets?: GridFacet[];
  searchPlaceholder?: string;
  /** Renders the bulk action buttons for the current selection; enables row checkboxes. */
  bulkActions?: (rows: T[], clear: () => void) => ReactNode;
  /** `paged` (default) or `virtual` (windowed rows inside a fixed-height scroller). */
  mode?: 'paged' | 'virtual';
  pageSize?: number;
  /** Height of the virtual scroller in px. */
  height?: number;
  csvName?: string;
  /** When set, the view (search, sort, filters, columns, density, page) lives in the URL under this prefix. */
  urlKey?: string;
  defaultSort?: string;
  defaultDensity?: GridDensity;
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  emptyTitle?: string;
  emptyDescription?: string;
  /** Next step shown in the empty state (e.g. "Add a camera"); hidden while a search or filter is active. */
  emptyAction?: ReactNode;
  toolbar?: ReactNode;
  onRowClick?: (row: T) => void;
  className?: string;
}

export function DataGrid<T extends RowData>(props: DataGridProps<T>) {
  return props.urlKey ? <UrlGrid {...props} urlKey={props.urlKey} /> : <LocalGrid {...props} />;
}

function defaults<T extends RowData>(p: DataGridProps<T>): GridView {
  return { q: '', sort: p.defaultSort ?? '', filters: {}, hidden: [], density: p.defaultDensity ?? 'comfortable', page: 0 };
}

function LocalGrid<T extends RowData>(props: DataGridProps<T>) {
  const [view, setView] = useState<GridView>(() => defaults(props));
  return <GridInner {...props} view={view} setView={(patch) => setView((v) => ({ ...v, ...patch }))} />;
}

function UrlGrid<T extends RowData>(props: DataGridProps<T> & { urlKey: string }) {
  const d = defaults(props);
  const k = props.urlKey;
  const [s, set] = useQueryStates(
    {
      q: parseAsString.withDefault(''),
      sort: parseAsString.withDefault(d.sort),
      f: parseAsString.withDefault(''),
      hide: parseAsString.withDefault(''),
      d: parseAsString.withDefault(d.density),
      p: parseAsString.withDefault('0'),
    },
    { urlKeys: { q: `${k}.q`, sort: `${k}.sort`, f: `${k}.f`, hide: `${k}.hide`, d: `${k}.d`, p: `${k}.p` }, history: 'replace', clearOnDefault: true },
  );
  const { q, sort, f, hide, d: dens, p } = s;
  // Derived from the raw strings so the object identity only changes when the URL does.
  const view = useMemo<GridView>(
    () => ({ q, sort, filters: decodeFilters(f), hidden: hide ? hide.split(',') : [], density: dens === 'compact' ? 'compact' : 'comfortable', page: Math.max(0, Number.parseInt(p, 10) || 0) }),
    [q, sort, f, hide, dens, p],
  );
  return (
    <GridInner
      {...props}
      view={view}
      setView={(patch) =>
        void set({
          ...(patch.q !== undefined ? { q: patch.q } : {}),
          ...(patch.sort !== undefined ? { sort: patch.sort } : {}),
          ...(patch.filters !== undefined ? { f: encodeFilters(patch.filters) } : {}),
          ...(patch.hidden !== undefined ? { hide: patch.hidden.join(',') } : {}),
          ...(patch.density !== undefined ? { d: patch.density } : {}),
          ...(patch.page !== undefined ? { p: String(patch.page) } : {}),
        })
      }
    />
  );
}

function GridInner<T extends RowData>({
  data,
  columns,
  info,
  getRowId,
  label,
  facets = [],
  searchPlaceholder,
  bulkActions,
  mode = 'paged',
  pageSize = 10,
  height = 420,
  csvName,
  loading,
  error,
  onRetry,
  emptyTitle,
  emptyDescription,
  emptyAction,
  toolbar,
  onRowClick,
  className,
  view,
  setView,
}: DataGridProps<T> & { view: GridView; setView: (patch: Partial<GridView>) => void }) {
  const t = useTranslations('ds.grid');
  const [selection, setSelection] = useState<RowSelectionState>({});
  const stableData = useMemo(() => data as T[], [data]);

  const sorting = useMemo(() => (view.sort ? [{ id: view.sort.replace(/^-/, ''), desc: view.sort.startsWith('-') }] : []), [view.sort]);
  const columnFilters = useMemo(() => Object.entries(view.filters).map(([id, value]) => ({ id, value })), [view.filters]);
  const columnVisibility = useMemo(() => Object.fromEntries(view.hidden.map((id) => [id, false])), [view.hidden]);
  const pagination = useMemo(() => ({ pageIndex: mode === 'virtual' ? 0 : view.page, pageSize: mode === 'virtual' ? Math.max(stableData.length, 1) : pageSize }), [mode, view.page, pageSize, stableData.length]);

  const table = useTable({
    features: gridFeatures,
    columns,
    data: stableData,
    getRowId,
    state: { sorting, columnFilters, globalFilter: view.q, columnVisibility, rowSelection: selection, pagination },
    onSortingChange: (u) => {
      const next = typeof u === 'function' ? u(sorting) : u;
      const s = next[0];
      setView({ sort: s ? `${s.desc ? '-' : ''}${s.id}` : '', page: 0 });
    },
    onRowSelectionChange: (u) => setSelection((prev) => (typeof u === 'function' ? u(prev) : u)),
    globalFilterFn: 'includesString',
    enableRowSelection: Boolean(bulkActions),
    autoResetPageIndex: false,
    enableSortingRemoval: true,
    sortDescFirst: false,
  });

  const rows = table.getRowModel().rows;
  const filteredCount = table.getPrePaginatedRowModel().rows.length;
  const pageCount = Math.max(1, Math.ceil(filteredCount / pageSize));
  const selected = table.getSelectedRowModel().rows.map((r) => r.original);
  const clearSelection = () => setSelection({});
  const leafColumns = table.getAllLeafColumns();
  const visibleColumns = leafColumns.filter((c) => c.getIsVisible());
  const activeFilters = Object.entries(view.filters).flatMap(([id, vals]) => vals.map((v) => ({ id, v })));
  const colCount = visibleColumns.length + (bulkActions ? 1 : 0);
  const cellPad = view.density === 'compact' ? 'py-1' : 'py-2.5';
  const rowHeight = view.density === 'compact' ? 33 : 45;

  const exportCsv = () => {
    const src = table.getPrePaginatedRowModel().rows;
    const head = visibleColumns.map((c) => info[c.id]?.label ?? c.id);
    const body = src.map((r) =>
      visibleColumns.map((c) => {
        const custom = info[c.id]?.csv;
        const v: unknown = custom ? custom(r.original) : r.getValue(c.id);
        return v === null || v === undefined ? '' : typeof v === 'number' || typeof v === 'boolean' ? v : String(v);
      }),
    );
    downloadCsv(`${csvName ?? 'export'}.csv`, [head, ...body]);
  };

  const toggleFilter = (columnId: string, value: string) => {
    const cur = view.filters[columnId] ?? [];
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value];
    const filters = { ...view.filters, [columnId]: next };
    if (!next.length) delete filters[columnId];
    setView({ filters, page: 0 });
  };

  // virtual scroll
  const scrollRef = useRef<HTMLDivElement>(null);
  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Virtual returns unstable functions by design
  const virtualizer = useVirtualizer({ count: mode === 'virtual' ? rows.length : 0, getScrollElement: () => scrollRef.current, estimateSize: () => rowHeight, overscan: 12 });
  const vItems = mode === 'virtual' ? virtualizer.getVirtualItems() : [];
  const padTop = vItems[0]?.start ?? 0;
  const padBottom = mode === 'virtual' && vItems.length ? virtualizer.getTotalSize() - (vItems[vItems.length - 1]?.end ?? 0) : 0;
  const renderRows: Row<GridFeatures, T>[] = mode === 'virtual' && vItems.length ? vItems.map((v) => rows[v.index]).filter((r): r is Row<GridFeatures, T> => Boolean(r)) : rows;

  return (
    <div className={cn('relative grid min-w-0 gap-0', className)} data-density={view.density}>
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="min-w-40 flex-1 sm:max-w-64">
          <Input
            type="search"
            value={view.q}
            onChange={(e) => setView({ q: e.target.value, page: 0 })}
            placeholder={searchPlaceholder ?? t('search')}
            aria-label={searchPlaceholder ?? t('search')}
            leading={<Search />}
            className="h-8"
          />
        </div>
        {facets.map((f) => {
          const active = view.filters[f.columnId] ?? [];
          return (
            <DropdownMenu key={f.columnId}>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" className="border-dashed">
                  <ListFilter aria-hidden />
                  {f.label}
                  {active.length ? <span className="tabular rounded bg-accent px-1 text-2xs text-primary">{active.length}</span> : null}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuLabel>{f.label}</DropdownMenuLabel>
                {f.options.map((o) => (
                  <DropdownMenuCheckboxItem key={o.value} checked={active.includes(o.value)} onCheckedChange={() => toggleFilter(f.columnId, o.value)} onSelect={(e) => e.preventDefault()}>
                    {o.icon}
                    {o.label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          );
        })}
        {toolbar}
        <div className="ms-auto flex items-center gap-1">
          <SegmentedControl
            size="sm"
            label={t('density')}
            value={view.density}
            onValueChange={(d) => setView({ density: d })}
            options={[
              { value: 'comfortable', label: t('comfortable'), icon: <Rows3 aria-hidden />, iconOnly: true },
              { value: 'compact', label: t('compact'), icon: <Rows4 aria-hidden />, iconOnly: true },
            ]}
          />
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton label={t('columns')} size="sm">
                <Columns3 aria-hidden />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent>
              <DropdownMenuLabel>{t('columns')}</DropdownMenuLabel>
              {leafColumns
                .filter((c) => !info[c.id]?.pinned)
                .map((c) => (
                  <DropdownMenuCheckboxItem
                    key={c.id}
                    checked={!view.hidden.includes(c.id)}
                    onCheckedChange={(on) => setView({ hidden: on ? view.hidden.filter((h) => h !== c.id) : [...view.hidden, c.id] })}
                    onSelect={(e) => e.preventDefault()}
                  >
                    {info[c.id]?.label ?? c.id}
                  </DropdownMenuCheckboxItem>
                ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <IconButton label={t('exportCsv')} size="sm" onClick={exportCsv} disabled={!filteredCount}>
            <Download aria-hidden />
          </IconButton>
        </div>
      </div>

      {activeFilters.length ? (
        <ul className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2" aria-label={t('activeFilters')}>
          {activeFilters.map(({ id, v }) => {
            const facet = facets.find((f) => f.columnId === id);
            const opt = facet?.options.find((o) => o.value === v);
            return (
              <li key={`${id}:${v}`}>
                <button
                  type="button"
                  onClick={() => toggleFilter(id, v)}
                  className="inline-flex h-6 items-center gap-1 rounded-full border border-brand-line bg-accent ps-2 pe-1 text-xs text-primary outline-none hover:brightness-110 focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="text-muted-foreground">{facet?.label ?? id}:</span>
                  {opt?.label ?? v}
                  <X className="size-3" aria-hidden />
                  <span className="sr-only">{t('removeFilter')}</span>
                </button>
              </li>
            );
          })}
          <li>
            <Button variant="ghost" size="xs" onClick={() => setView({ filters: {}, page: 0 })}>
              {t('clearFilters')}
            </Button>
          </li>
        </ul>
      ) : null}

      <TableScroll ref={scrollRef} style={mode === 'virtual' ? { maxHeight: height, overflowY: 'auto' } : undefined} tabIndex={mode === 'virtual' ? 0 : undefined}>
        <Table aria-label={label} aria-rowcount={filteredCount}>
          <THead className={mode === 'virtual' ? 'sticky top-0 z-10' : undefined}>
            {table.getHeaderGroups().map((hg) => (
              <tr key={hg.id}>
                {bulkActions ? (
                  <Th className="w-9 pe-0">
                    <Checkbox
                      aria-label={t('selectAll')}
                      checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? 'indeterminate' : false}
                      onCheckedChange={(v) => table.toggleAllPageRowsSelected(v === true)}
                    />
                  </Th>
                ) : null}
                {hg.headers
                  .filter((h) => h.column.getIsVisible())
                  .map((h) => {
                    const meta = info[h.column.id];
                    const sorted = h.column.getIsSorted();
                    const canSort = h.column.getCanSort();
                    return (
                      <Th key={h.id} aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : canSort ? 'none' : undefined} className={cn(meta?.align === 'end' && 'text-end', meta?.className)}>
                        {canSort ? (
                          <button
                            type="button"
                            onClick={h.column.getToggleSortingHandler()}
                            className={cn('-mx-1.5 inline-flex h-7 items-center gap-1 rounded-md px-1.5 outline-none hover:bg-surface-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring', sorted && 'text-foreground')}
                          >
                            {meta?.label ?? h.column.id}
                            {sorted === 'asc' ? <ArrowUp className="size-3" aria-hidden /> : sorted === 'desc' ? <ArrowDown className="size-3" aria-hidden /> : <ChevronsUpDown className="size-3 opacity-50" aria-hidden />}
                          </button>
                        ) : (
                          (meta?.label ?? h.column.id)
                        )}
                      </Th>
                    );
                  })}
              </tr>
            ))}
          </THead>
          <TBody>
            {loading ? (
              Array.from({ length: Math.min(pageSize, 6) }, (_, i) => (
                <tr key={i}>
                  <Td colSpan={colCount} className={cellPad}>
                    <Skeleton className="h-5 w-full" />
                  </Td>
                </tr>
              ))
            ) : error ? (
              <tr>
                <Td colSpan={colCount}>
                  <ErrorState error={error} onRetry={onRetry} compact />
                </Td>
              </tr>
            ) : rows.length === 0 ? (
              <tr>
                <Td colSpan={colCount}>
                  <EmptyState compact title={emptyTitle ?? t('empty')} description={view.q || activeFilters.length ? t('emptyFiltered') : emptyDescription} action={view.q || activeFilters.length ? undefined : emptyAction} />
                </Td>
              </tr>
            ) : (
              <>
                {padTop > 0 ? (
                  <tr aria-hidden>
                    <td colSpan={colCount} style={{ height: padTop }} />
                  </tr>
                ) : null}
                {renderRows.map((row) => (
                  <Tr
                    key={row.id}
                    data-selected={row.getIsSelected() || undefined}
                    data-testid="grid-row"
                    onClick={onRowClick ? () => onRowClick(row.original) : undefined}
                    className={onRowClick ? 'cursor-pointer' : undefined}
                    style={mode === 'virtual' ? { height: rowHeight } : undefined}
                  >
                    {bulkActions ? (
                      <Td className={cn('w-9 pe-0', cellPad)} onClick={(e) => e.stopPropagation()}>
                        <Checkbox aria-label={t('selectRow')} checked={row.getIsSelected()} onCheckedChange={(v) => row.toggleSelected(v === true)} />
                      </Td>
                    ) : null}
                    {row.getVisibleCells().map((cell) => {
                      const meta = info[cell.column.id];
                      return (
                        <Td key={cell.id} className={cn(cellPad, meta?.align === 'end' && 'tabular text-end', meta?.className)}>
                          <table.FlexRender cell={cell} />
                        </Td>
                      );
                    })}
                  </Tr>
                ))}
                {padBottom > 0 ? (
                  <tr aria-hidden>
                    <td colSpan={colCount} style={{ height: padBottom }} />
                  </tr>
                ) : null}
              </>
            )}
          </TBody>
        </Table>
      </TableScroll>

      <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-1.5 text-xs text-faint">
        <span className="tabular" role="status">
          {t('rowCount', { count: filteredCount, total: stableData.length })}
        </span>
        {mode === 'paged' && pageCount > 1 ? (
          <div className="flex items-center gap-1">
            <span className="tabular me-1">{t('pageOf', { page: Math.min(view.page + 1, pageCount), pages: pageCount })}</span>
            <IconButton label={t('prevPage')} size="xs" variant="outline" disabled={view.page <= 0} onClick={() => setView({ page: view.page - 1 })}>
              <ChevronLeft aria-hidden className="rtl:rotate-180" />
            </IconButton>
            <IconButton label={t('nextPage')} size="xs" variant="outline" disabled={view.page >= pageCount - 1} onClick={() => setView({ page: view.page + 1 })}>
              <ChevronRight aria-hidden className="rtl:rotate-180" />
            </IconButton>
          </div>
        ) : null}
      </div>

      {bulkActions && selected.length > 0 ? (
        <div role="toolbar" aria-label={t('bulkActions')} className="pointer-events-none sticky bottom-3 z-20 -mt-12 flex justify-center px-3 pb-1">
          <div className="pointer-events-auto flex animate-pop flex-wrap items-center gap-2 rounded-xl border border-border-strong bg-surface-3 py-1.5 ps-3 pe-1.5 text-xs shadow-pop">
            <span className="tabular font-medium">{t('selected', { count: selected.length })}</span>
            <span aria-hidden className="h-4 w-px bg-border-strong" />
            {bulkActions(selected, clearSelection)}
            <IconButton label={t('clearSelection')} size="xs" onClick={clearSelection}>
              <X aria-hidden />
            </IconButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
