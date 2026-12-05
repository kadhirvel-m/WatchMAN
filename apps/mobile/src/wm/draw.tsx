/**
 * Touch drawing: customer signature pad and the camera zone sketch (tap to place polygon
 * points on a snapshot). Both have non-gesture alternatives for accessibility: the signature
 * accepts a typed name, the zone sketch has preset zones and undo/clear buttons.
 */
import { useRef, useState } from 'react';
import { Pressable, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import Svg, { Circle, Path, Polygon, Text as SvgText } from 'react-native-svg';
import { useTranslation } from 'react-i18next';

import { Button } from '@/ds/Button';
import { I } from '@/ds/icons';
import { Text } from '@/ds/Text';
import { useTheme } from '@/ds/theme';
import { radius } from '@/ds/tokens';
import { useLatest, usePanResponder } from '@/lib/hooks';
import type { Pt } from '@/technician/jobStore';

import { SimScene, sceneKind } from './SimScene';
import { DemoLabel, isDemoMedia } from './media';

const W = 320;
const H = 160;

export function SignaturePad({ onChange, testID = 'signature-pad' }: { onChange: (svg: string | null) => void; testID?: string }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const [strokes, setStrokes] = useState<Pt[][]>([]);
  const size = useRef({ w: W, h: H });
  const cur = useRef<Pt[]>([]);
  const toPt = (e: GestureResponderEvent): Pt => ({ x: (e.nativeEvent.locationX / size.current.w) * W, y: (e.nativeEvent.locationY / size.current.h) * H });
  const emit = (s: Pt[][]) => onChange(s.length ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">${s.map((st) => `<path d="${path(st)}" fill="none" stroke="#000" stroke-width="2.5"/>`).join('')}</svg>` : null);
  const emitRef = useLatest(emit);
  const pan = usePanResponder(() => ({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        cur.current = [toPt(e)];
        setStrokes((s) => [...s, cur.current]);
      },
      onPanResponderMove: (e) => {
        cur.current = [...cur.current, toPt(e)];
        setStrokes((s) => [...s.slice(0, -1), cur.current]);
      },
      onPanResponderRelease: () => setStrokes((s) => {
        emitRef.current(s);
        return s;
      }),
    }));
  return (
    <View style={{ gap: 8 }}>
      <View
        testID={testID}
        onLayout={(e: LayoutChangeEvent) => (size.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
        {...pan.panHandlers}
        accessible
        accessibilityLabel={t('signature.padA11y')}
        style={{ width: '100%', aspectRatio: W / H, borderRadius: radius.lg, borderWidth: 1, borderColor: c.borderStrong, backgroundColor: '#ffffff', overflow: 'hidden' }}
      >
        <Svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`}>
          <Path d={`M20 ${H - 34} H${W - 20}`} stroke="#c3cdd3" strokeDasharray="4 4" />
          {strokes.map((s, i) => <Path key={i} d={path(s)} fill="none" stroke="#0d1518" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />)}
        </Svg>
        {!strokes.length ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: 20, bottom: 40 }}>
            <Text variant="caption" color="#5f6e77">{t('signature.signHere')}</Text>
          </View>
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
        <Button label={t('signature.clear')} icon={I.RotateCcw} variant="ghost" size="sm" disabled={!strokes.length} onPress={() => { setStrokes([]); onChange(null); }} />
      </View>
    </View>
  );
}

function path(pts: Pt[]): string {
  if (!pts.length) return '';
  const [f, ...rest] = pts;
  return `M${f!.x.toFixed(1)} ${f!.y.toFixed(1)} ` + rest.map((p) => `L${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
}

const ZW = 480;
const ZH = 270;
const PRESETS: Record<string, Pt[]> = {
  counter: [{ x: 60, y: 60 }, { x: 420, y: 60 }, { x: 420, y: 170 }, { x: 60, y: 170 }],
  doorway: [{ x: 170, y: 120 }, { x: 310, y: 120 }, { x: 350, y: 240 }, { x: 130, y: 240 }],
  safe: [{ x: 240, y: 140 }, { x: 460, y: 140 }, { x: 470, y: 250 }, { x: 220, y: 250 }],
};

/** Tap on the snapshot to add zone corners (closed polygon). Coordinates are in the 480×270 frame. */
export function ZoneSketch({ kind, seed, points, onChange }: { kind?: string | null; seed: string; points: Pt[]; onChange: (p: Pt[]) => void }) {
  const { t } = useTranslation();
  const { c } = useTheme();
  const size = useRef({ w: ZW, h: ZH });
  const add = (e: GestureResponderEvent) => onChange([...points, { x: (e.nativeEvent.locationX / size.current.w) * ZW, y: (e.nativeEvent.locationY / size.current.h) * ZH }].slice(0, 10));
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        onPress={add}
        onLayout={(e: LayoutChangeEvent) => (size.current = { w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
        accessibilityRole="button"
        accessibilityLabel={t('zone.canvasA11y', { count: points.length })}
        accessibilityHint={t('zone.canvasHint')}
        style={{ width: '100%', aspectRatio: 16 / 9, borderRadius: radius.lg, overflow: 'hidden', backgroundColor: c.video, borderWidth: 1, borderColor: c.border }}
        testID="zone-canvas"
      >
        <SimScene kind={sceneKind(kind)} seed={seed} t={5} />
        <View pointerEvents="none" style={{ position: 'absolute', inset: 0 }}>
          <Svg width="100%" height="100%" viewBox={`0 0 ${ZW} ${ZH}`}>
            {points.length > 2 ? <Polygon points={points.map((p) => `${p.x},${p.y}`).join(' ')} fill={c.goldSolid} fillOpacity={0.22} stroke={c.goldSolid} strokeWidth={2.5} /> : null}
            {points.length === 2 ? <Path d={`M${points[0]!.x} ${points[0]!.y} L${points[1]!.x} ${points[1]!.y}`} stroke={c.goldSolid} strokeWidth={2.5} /> : null}
            {points.map((p, i) => (
              <Circle key={i} cx={p.x} cy={p.y} r={7} fill={c.goldSolid} stroke="#000" strokeWidth={1.5} />
            ))}
            {points.map((p, i) => (
              <SvgText key={`t${i}`} x={p.x} y={p.y + 3.5} fontSize={9} fontWeight="700" fill="#000" textAnchor="middle">{i + 1}</SvgText>
            ))}
          </Svg>
        </View>
        {isDemoMedia() ? (
          <View pointerEvents="none" style={{ position: 'absolute', left: 8, bottom: 8 }}>
            <DemoLabel />
          </View>
        ) : null}
      </Pressable>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {Object.keys(PRESETS).map((k) => (
          <Button key={k} label={t(`zone.preset.${k}`)} variant="secondary" size="sm" onPress={() => onChange(PRESETS[k]!)} />
        ))}
        <View style={{ flex: 1 }} />
        <Button label={t('zone.undo')} icon={I.Undo2} variant="ghost" size="sm" disabled={!points.length} onPress={() => onChange(points.slice(0, -1))} />
        <Button label={t('zone.clear')} variant="ghost" size="sm" disabled={!points.length} onPress={() => onChange([])} />
      </View>
    </View>
  );
}
