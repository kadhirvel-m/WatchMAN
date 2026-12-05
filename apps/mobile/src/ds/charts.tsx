/**
 * Small SVG charts (no chart library): sparkline, stacked bars, donut, segmented meter.
 * Every chart has an accessible text summary — the visual is decorative for screen readers.
 */
import { View } from 'react-native';
import Svg, { Circle, G, Line, Path, Rect } from 'react-native-svg';

import { Text } from './Text';
import { useTheme } from './theme';

export function Sparkline({ data, color, width = 96, height = 28, fill = true }: { data: number[]; color?: string; width?: number; height?: number; fill?: boolean }) {
  const { c } = useTheme();
  const col = color ?? c.primary;
  if (data.length < 2) return <View style={{ width, height }} />;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const span = max - min || 1;
  const pts = data.map((v, i) => [(i / (data.length - 1)) * width, height - 2 - ((v - min) / span) * (height - 4)] as const);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  const last = pts[pts.length - 1]!;
  return (
    <Svg width={width} height={height} accessible={false}>
      {fill ? <Path d={`${d} L${width} ${height} L0 ${height} Z`} fill={col} opacity={0.12} /> : null}
      <Path d={d} stroke={col} strokeWidth={1.6} fill="none" strokeLinejoin="round" strokeLinecap="round" />
      <Circle cx={last[0]} cy={last[1]} r={2.4} fill={col} />
    </Svg>
  );
}

export type StackDatum = { label: string; parts: { value: number; color: string }[] };

/** Stacked vertical bars (alerts over time by severity). */
export function StackedBars({ data, height = 120, summary, axisEvery = 4 }: { data: StackDatum[]; height?: number; summary: string; axisEvery?: number }) {
  const { c } = useTheme();
  const max = Math.max(1, ...data.map((d) => d.parts.reduce((s, p) => s + p.value, 0)));
  const n = data.length;
  return (
    <View accessible accessibilityLabel={summary} accessibilityRole="image">
      <View style={{ height, flexDirection: 'row', alignItems: 'flex-end', gap: n > 16 ? 2 : 4 }}>
        {data.map((d, i) => {
          const total = d.parts.reduce((s, p) => s + p.value, 0);
          return (
            <View key={i} style={{ flex: 1, height: (total / max) * (height - 4) || 1, borderRadius: 2, overflow: 'hidden', backgroundColor: total ? undefined : c.chart.grid, justifyContent: 'flex-end' }}>
              {d.parts.filter((p) => p.value > 0).map(({ value: v, color }, j) => (
                <View key={j} style={{ height: `${(v / total) * 100}%`, backgroundColor: color, borderTopWidth: j ? 1 : 0, borderTopColor: c.surface }} />
              ))}
            </View>
          );
        })}
      </View>
      <View style={{ flexDirection: 'row', marginTop: 6 }}>
        {data.map((d, i) => (
          <View key={i} style={{ flex: 1, alignItems: 'center' }}>
            {i % axisEvery === 0 ? <Text variant="caption" tone="faint" style={{ fontSize: 10 }} numberOfLines={1}>{d.label}</Text> : null}
          </View>
        ))}
      </View>
    </View>
  );
}

export function Donut({ parts, size = 96, stroke = 12, center, sub, summary }: { parts: { value: number; color: string }[]; size?: number; stroke?: number; center?: string; sub?: string; summary: string }) {
  const { c } = useTheme();
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const total = parts.reduce((s, p) => s + p.value, 0) || 1;
  const arcs = parts.filter((p) => p.value > 0).reduce<{ color: string; len: number; offset: number }[]>((out, p) => {
    const prev = out[out.length - 1];
    out.push({ color: p.color, len: (p.value / total) * circ, offset: prev ? prev.offset + prev.len : 0 });
    return out;
  }, []);
  return (
    <View accessible accessibilityLabel={summary} accessibilityRole="image" style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <G rotation={-90} origin={`${size / 2}, ${size / 2}`}>
          <Circle cx={size / 2} cy={size / 2} r={r} stroke={c.chart.grid} strokeWidth={stroke} fill="none" />
          {arcs.map((a, i) => (
            <Circle key={i} cx={size / 2} cy={size / 2} r={r} stroke={a.color} strokeWidth={stroke} fill="none" strokeDasharray={`${Math.max(0, a.len - 2)} ${circ}`} strokeDashoffset={-a.offset} />
          ))}
        </G>
      </Svg>
      {center ? <Text variant="h2" style={{ fontVariant: ['tabular-nums'] }}>{center}</Text> : null}
      {sub ? <Text variant="caption" tone="faint" style={{ fontSize: 10, lineHeight: 12 }}>{sub}</Text> : null}
    </View>
  );
}

/** Horizontal segmented meter (e.g. cameras online / degraded / offline). */
export function Meter({ parts, height = 6 }: { parts: { value: number; color: string }[]; height?: number }) {
  const { c } = useTheme();
  const total = parts.reduce((s, p) => s + p.value, 0);
  return (
    <View accessible={false} style={{ flexDirection: 'row', gap: 3, height }}>
      {total === 0 ? <View style={{ flex: 1, backgroundColor: c.surface3, borderRadius: height }} /> : null}
      {parts.filter((p) => p.value > 0).map(({ value: grow, color }, i) => (
        <View key={i} style={{ flex: grow, backgroundColor: color, borderRadius: height }} />
      ))}
    </View>
  );
}

/** Thin vertical gridline chart for recording coverage (segments + gaps on a 24 h axis). */
export function CoverageStrip({ segments, height = 18, color }: { segments: { start: number; end: number; kind: 'ok' | 'gap' | 'event'; color?: string }[]; height?: number; color?: string }) {
  const { c } = useTheme();
  return (
    <Svg width="100%" height={height} viewBox={`0 0 1000 ${height}`} preserveAspectRatio="none" accessible={false}>
      <Rect x={0} y={0} width={1000} height={height} fill={c.surface3} rx={3} />
      {segments.map((s, i) =>
        s.kind === 'event' ? (
          <Line key={i} x1={s.start * 1000} x2={s.start * 1000} y1={0} y2={height} stroke={s.color ?? c.goldSolid} strokeWidth={6} />
        ) : (
          <Rect key={i} x={s.start * 1000} y={s.kind === 'gap' ? 0 : 3} width={Math.max(2, (s.end - s.start) * 1000)} height={s.kind === 'gap' ? height : height - 6} fill={s.kind === 'gap' ? c.destructive + '55' : (color ?? c.primary) + 'aa'} />
        ),
      )}
    </Svg>
  );
}
