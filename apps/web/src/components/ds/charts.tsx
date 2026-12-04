'use client';
import { useId, type ReactNode } from 'react';
import { Area, AreaChart, Bar, BarChart, BarStack, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { cn } from '@/lib/utils';
import { useReducedMotion } from '@/lib/use-reduced-motion';
import { Skeleton } from './states';

/*
 * Charts are themed entirely from CSS variables (see globals.css → --chart-*), so they follow the
 * theme without re-rendering. Every chart is wrapped in <ChartFrame>, which provides the accessible
 * name, a visually-hidden data table for screen readers, and the loading / empty states.
 */

export interface ChartSeries {
  key: string;
  label: string;
  color: string;
}

const axisTick = { fill: 'var(--chart-axis)', fontSize: 11 } as const;

export function ChartFrame({
  label,
  height,
  fill,
  loading,
  empty,
  emptyText,
  table,
  children,
  className,
}: {
  /** Accessible name: say what the chart shows and its headline number. */
  label: string;
  height: number;
  /** Grow to the parent's height (which must be definite); `height` becomes the minimum. */
  fill?: boolean | undefined;
  loading?: boolean | undefined;
  empty?: boolean | undefined;
  emptyText?: string | undefined;
  /** Rows for the screen-reader table: [header..., ...rows]. */
  table?: { head: string[]; rows: (string | number)[][] } | undefined;
  children: ReactNode;
  className?: string;
}) {
  return (
    <figure className={cn('relative m-0 w-full min-w-0', className)} style={fill ? { height: '100%', minHeight: height } : { height }}>
      {loading ? (
        <div className="flex h-full items-end gap-1.5" aria-hidden>
          {Array.from({ length: 24 }, (_, i) => (
            <Skeleton key={i} className="flex-1 rounded-sm" />
          ))}
        </div>
      ) : empty ? (
        <div className="bg-grid grid h-full place-items-center rounded-lg border border-dashed border-border text-xs text-faint">{emptyText}</div>
      ) : (
        <div role="img" aria-label={label} className="h-full w-full [&_.recharts-surface]:outline-none">
          {children}
        </div>
      )}
      {table && !loading && !empty ? (
        <div className="sr-only">
          <table>
            <caption>{label}</caption>
            <thead>
              <tr>
                {table.head.map((h) => (
                  <th key={h} scope="col">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r, i) => (
                <tr key={i}>
                  {r.map((c, j) =>
                    j === 0 ? (
                      <th key={j} scope="row">
                        {c}
                      </th>
                    ) : (
                      <td key={j}>{c}</td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </figure>
  );
}

interface TipEntry {
  dataKey?: unknown;
  name?: unknown;
  value?: unknown;
  color?: string | undefined;
  payload?: Record<string, unknown>;
}

/** Shared tooltip body: title, one row per series (swatch + label + tabular value), optional total. */
export function ChartTooltip({
  active,
  payload,
  label,
  series,
  totalLabel,
  format = (v) => String(v),
  titleKey,
}: {
  active?: boolean;
  payload?: readonly TipEntry[];
  label?: unknown;
  series: readonly ChartSeries[];
  totalLabel?: string | undefined;
  format?: ((v: number) => string) | undefined;
  /** Use a field of the datum as the title instead of the axis label. */
  titleKey?: string | undefined;
}) {
  if (!active || !payload?.length) return null;
  const datum = payload[0]?.payload ?? {};
  const rows = series.map((s) => ({ ...s, value: Number(datum[s.key] ?? 0) }));
  const total = rows.reduce((a, r) => a + r.value, 0);
  const title = titleKey ? String(datum[titleKey] ?? '') : String(label ?? '');
  return (
    <div className="pointer-events-none min-w-36 rounded-lg border border-border-strong bg-surface-3 px-2.5 py-2 text-xs shadow-pop">
      <p className="mb-1.5 font-medium text-foreground">{title}</p>
      <ul className="grid gap-1">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <span aria-hidden className="size-2 rounded-[3px]" style={{ background: r.color }} />
              {r.label}
            </span>
            <span className="tabular font-medium text-foreground">{format(r.value)}</span>
          </li>
        ))}
      </ul>
      {totalLabel && rows.length > 1 ? (
        <p className="mt-1.5 flex items-center justify-between gap-4 border-t border-border pt-1.5 text-muted-foreground">
          {totalLabel}
          <span className="tabular font-semibold text-foreground">{format(total)}</span>
        </p>
      ) : null}
    </div>
  );
}

export function ChartLegend({ series, className }: { series: readonly (ChartSeries & { value?: number | string })[]; className?: string }) {
  return (
    <ul className={cn('flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground', className)}>
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span aria-hidden className="size-2 rounded-[3px]" style={{ background: s.color }} />
          {s.label}
          {s.value !== undefined ? <span className="tabular font-medium text-foreground">{s.value}</span> : null}
        </li>
      ))}
    </ul>
  );
}

export type ChartDatum = Record<string, string | number | null>;

/** Stacked bars over time (alerts by severity). `series` order = bottom → top. */
/**
 * Plot margins. The top margin leaves room for half of the top y-axis label (it is centred on its grid line), and the
 * y-axis gets its own width instead of a negative left margin, so the first label is never clipped.
 */
const CHART_MARGIN = { top: 10, right: 8, bottom: 0, left: 0 };
const Y_AXIS_WIDTH = 36;

export function StackedBarChart({
  data,
  series,
  xKey = 'label',
  titleKey,
  label,
  height = 240,
  fill,
  loading,
  emptyText,
  totalLabel,
  tickEvery,
  yWidth = Y_AXIS_WIDTH,
  yTickFormatter,
}: {
  data: ChartDatum[];
  series: readonly ChartSeries[];
  xKey?: string;
  titleKey?: string;
  label: string;
  height?: number;
  fill?: boolean;
  loading?: boolean;
  emptyText?: string;
  totalLabel?: string;
  /** Show every n-th x tick (dense hourly series). */
  tickEvery?: number;
  /** Width reserved for the y-axis labels (px); widen it for long formatted values (₹, %, durations). */
  yWidth?: number;
  /** Formats y-axis tick labels (e.g. compact ₹). */
  yTickFormatter?: (v: number) => string;
}) {
  const reduced = useReducedMotion();
  const empty = !loading && data.every((d) => series.every((s) => !Number(d[s.key])));
  return (
    <ChartFrame
      label={label}
      height={height}
      fill={fill}
      loading={loading}
      empty={empty}
      emptyText={emptyText}
      table={{
        head: ['', ...series.map((s) => s.label)],
        rows: data.map((d) => [String(d[titleKey ?? xKey] ?? ''), ...series.map((s) => Number(d[s.key] ?? 0))]),
      }}
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={CHART_MARGIN} barCategoryGap="22%">
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey={xKey} tickLine={false} axisLine={false} tick={axisTick} tickMargin={8} interval={tickEvery ? tickEvery - 1 : 'preserveStartEnd'} minTickGap={12} />
          <YAxis tickLine={false} axisLine={false} tick={axisTick} allowDecimals={false} width={yWidth} tickFormatter={yTickFormatter} />
          <Tooltip
            cursor={{ fill: 'var(--foreground)', fillOpacity: 0.05, radius: 4 }}
            content={(p) => <ChartTooltip {...p} series={[...series].reverse()} totalLabel={totalLabel} titleKey={titleKey} />}
            isAnimationActive={false}
          />
          <BarStack radius={[3, 3, 0, 0]}>
            {series.map((s) => (
              <Bar key={s.key} dataKey={s.key} name={s.label} fill={s.color} maxBarSize={28} isAnimationActive={!reduced} animationDuration={420} />
            ))}
          </BarStack>
        </BarChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

/** Area / line trend with an optional dashed comparison series. */
export function AreaTrendChart({
  data,
  series,
  xKey = 'label',
  label,
  height = 200,
  loading,
  emptyText,
  format,
  tickEvery,
  yWidth = Y_AXIS_WIDTH,
}: {
  data: ChartDatum[];
  /** First series is filled; the rest render as dashed lines. */
  series: readonly ChartSeries[];
  xKey?: string;
  label: string;
  height?: number;
  loading?: boolean;
  emptyText?: string;
  format?: (v: number) => string;
  tickEvery?: number;
  /** Width reserved for the y-axis labels (px). */
  yWidth?: number;
}) {
  const uid = useId().replace(/:/g, '');
  const reduced = useReducedMotion();
  const empty = !loading && data.every((d) => series.every((s) => !Number(d[s.key])));
  // A line needs two points: with fewer (early in the day) show the points themselves.
  const firstKey = series[0]?.key ?? '';
  const sparse = data.filter((d) => d[firstKey] !== null && d[firstKey] !== undefined).length < 3;
  return (
    <ChartFrame
      label={label}
      height={height}
      loading={loading}
      empty={empty}
      emptyText={emptyText}
      table={{
        head: ['', ...series.map((s) => s.label)],
        rows: data.map((d) => [String(d[xKey] ?? ''), ...series.map((s) => Number(d[s.key] ?? 0))]),
      }}
    >
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={CHART_MARGIN}>
          <defs>
            <linearGradient id={`g${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={series[0]?.color} stopOpacity={0.32} />
              <stop offset="100%" stopColor={series[0]?.color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey={xKey} tickLine={false} axisLine={false} tick={axisTick} tickMargin={8} interval={tickEvery ? tickEvery - 1 : 'preserveStartEnd'} minTickGap={16} />
          <YAxis tickLine={false} axisLine={false} tick={axisTick} allowDecimals={false} width={yWidth} tickFormatter={format} />
          <Tooltip cursor={{ stroke: 'var(--border-strong)', strokeDasharray: '3 3' }} content={(p) => <ChartTooltip {...p} series={series} format={format} />} isAnimationActive={false} />
          {series.map((s, i) => (
            <Area
              key={s.key}
              type="monotone"
              dataKey={s.key}
              name={s.label}
              stroke={s.color}
              strokeWidth={i === 0 ? 2 : 1.5}
              strokeDasharray={i === 0 ? undefined : '4 4'}
              fill={i === 0 ? `url(#g${uid})` : 'none'}
              dot={sparse && i === 0 ? { r: 3, strokeWidth: 0, fill: s.color } : false}
              activeDot={{ r: 3.5, strokeWidth: 2, stroke: 'var(--surface)' }}
              isAnimationActive={!reduced}
              animationDuration={480}
            />
          ))}
        </AreaChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
}

/** Donut with a centred headline. Legend is rendered by the caller (ChartLegend) so it can wrap. */
export function DonutChart({
  data,
  label,
  size = 132,
  centerValue,
  centerLabel,
  loading,
  emptyText,
}: {
  data: { key: string; label: string; value: number; color: string }[];
  label: string;
  size?: number;
  centerValue: ReactNode;
  centerLabel: string;
  loading?: boolean;
  emptyText?: string;
}) {
  const reduced = useReducedMotion();
  const total = data.reduce((s, d) => s + d.value, 0);
  if (loading) return <Skeleton className="rounded-full" />;
  return (
    <figure className="relative m-0 shrink-0" style={{ width: size, height: size }}>
      <div role="img" aria-label={label} className="h-full w-full [&_.recharts-surface]:outline-none">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            {total > 0 ? (
              <Tooltip
                content={(p) => (
                  <ChartTooltip
                    {...p}
                    series={[
                      {
                        key: 'value',
                        label: String((p.payload?.[0]?.payload as { label?: string } | undefined)?.label ?? ''),
                        color: String((p.payload?.[0]?.payload as { color?: string } | undefined)?.color ?? ''),
                      },
                    ]}
                    titleKey="group"
                  />
                )}
                isAnimationActive={false}
              />
            ) : null}
            <Pie
              data={
                total > 0
                  ? data.filter((d) => d.value > 0).map((d) => ({ ...d, group: centerLabel }))
                  : [
                      {
                        key: 'none',
                        label: emptyText ?? '',
                        value: 1,
                        color: 'var(--surface-3)',
                        group: centerLabel,
                      },
                    ]
              }
              dataKey="value"
              nameKey="label"
              innerRadius="72%"
              outerRadius="100%"
              paddingAngle={total > 0 && data.filter((d) => d.value > 0).length > 1 ? 2.5 : 0}
              cornerRadius={3}
              stroke="none"
              startAngle={90}
              endAngle={-270}
              isAnimationActive={!reduced}
              animationDuration={480}
            >
              {(total > 0 ? data.filter((d) => d.value > 0) : [{ key: 'none', color: 'var(--surface-3)' }]).map((d) => (
                <Cell key={d.key} fill={d.color} />
              ))}
            </Pie>
          </PieChart>
        </ResponsiveContainer>
      </div>
      <figcaption className="pointer-events-none absolute inset-0 grid place-content-center text-center">
        <span className="tabular text-xl font-semibold leading-none tracking-tight">{centerValue}</span>
        <span className="mx-auto mt-1 max-w-[4.5rem] truncate text-2xs text-faint">{centerLabel}</span>
      </figcaption>
    </figure>
  );
}

const sparkTone = {
  brand: 'var(--chart-1)',
  gold: 'var(--chart-2)',
  danger: 'var(--chart-critical)',
  warning: 'var(--chart-high)',
  success: 'var(--success)',
  neutral: 'var(--chart-info)',
} as const;
export type SparkTone = keyof typeof sparkTone;

/** Inline trend line (hand-rolled SVG: no chart runtime for a 60px mark). Decorative by default. */
export function Sparkline({ data, tone = 'brand', width = 96, height = 28, className, label }: { data: readonly number[]; tone?: SparkTone; width?: number; height?: number; className?: string; label?: string }) {
  const uid = useId().replace(/:/g, '');
  if (data.length < 2) return <span className={className} style={{ width, height, display: 'inline-block' }} />;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pad = 2;
  const pts = data.map((v, i) => [(i / (data.length - 1)) * (width - pad * 2) + pad, height - pad - ((v - min) / span) * (height - pad * 2)] as const);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1]!;
  const color = sparkTone[tone];
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn('shrink-0 overflow-visible', className)} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <defs>
        <linearGradient id={`s${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.28} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={`${line} L${last[0].toFixed(1)} ${height} L${pts[0]![0].toFixed(1)} ${height} Z`} fill={`url(#s${uid})`} />
      <path d={line} fill="none" stroke={color} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={last[0]} cy={last[1]} r={2.25} fill={color} stroke="var(--surface)" strokeWidth={1.5} />
    </svg>
  );
}
