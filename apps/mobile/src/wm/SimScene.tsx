/**
 * Simulated camera scene — a designed stand-in for video where no real stream exists
 * (mock mode, demos, screenshots). It is deliberately stylised so nobody mistakes it for
 * footage, and every surface that renders it shows a "Demo footage" label.
 * Port of apps/web/src/components/wm/sim-scene.tsx. Motion is a pure function of `t`
 * (seconds), so the clip player can scrub and frame-step it exactly like a clip.
 */
import { useEffect, useState } from 'react';
import Svg, { Circle, Ellipse, G, Line, Path, Rect, Text as SvgText } from 'react-native-svg';

export type SceneKind = 'entrance' | 'counter_overhead' | 'safe' | 'general' | 'perimeter' | 'anpr' | 'dock';
export function sceneKind(kind: string | null | undefined): SceneKind {
  return kind === 'entrance' || kind === 'counter_overhead' || kind === 'safe' || kind === 'perimeter' || kind === 'anpr' || kind === 'dock' ? kind : 'general';
}

const INK = '#c3cfd4';
const BODY = '#8b9aa1';

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}
/** 0..1 triangle wave with period p seconds. */
const tri = (t: number, p: number, o = 0) => {
  const x = (((t + o) % p) + p) % p / p;
  return x < 0.5 ? x * 2 : 2 - x * 2;
};
const saw = (t: number, p: number, o = 0) => ((((t + o) % p) + p) % p) / p;

function Box({ w, h, x, y, label, color }: { w: number; h: number; x: number; y: number; label: string; color: string }) {
  return (
    <G>
      <Rect x={x} y={y} width={w} height={h} rx={2} fill={color} fillOpacity={0.07} stroke={color} strokeWidth={1.2} />
      <Rect x={x} y={y - 11} width={label.length * 4.6 + 8} height={11} rx={2} fill={color} />
      <SvgText x={x + 4} y={y - 3} fontSize={7.5} fontWeight="600" fill="#04110f">
        {label}
      </SvgText>
    </G>
  );
}
function Person({ x, y, s = 1, box, color }: { x: number; y: number; s?: number; box?: string | undefined; color: string }) {
  return (
    <G transform={`translate(${x} ${y}) scale(${s})`}>
      <Ellipse cx={0} cy={2} rx={14} ry={4} fill="#000" opacity={0.4} />
      <Rect x={-9} y={-46} width={18} height={47} rx={8} fill={BODY} />
      <Rect x={-9} y={-46} width={18} height={20} rx={8} fill="#a3b0b6" />
      <Circle cx={0} cy={-56} r={8.5} fill={INK} />
      {box ? <Box x={-18} y={-70} w={36} h={76} label={box} color={color} /> : null}
    </G>
  );
}
function TopPerson({ x, y, box, color, tone = BODY }: { x: number; y: number; box?: string | undefined; color: string; tone?: string }) {
  return (
    <G transform={`translate(${x} ${y})`}>
      <Ellipse cx={2} cy={3} rx={15} ry={10} fill="#000" opacity={0.35} />
      <Ellipse cx={0} cy={0} rx={14} ry={9} fill={tone} />
      <Circle cx={0} cy={0} r={6.5} fill={INK} />
      {box ? <Box x={-20} y={-16} w={40} h={32} label={box} color={color} /> : null}
    </G>
  );
}
function Floor({ horizon = 120 }: { horizon?: number }) {
  return (
    <G>
      <Rect x={0} y={horizon} width={480} height={270 - horizon} fill="#12191c" />
      {[-360, -200, -60, 80, 240, 400, 560, 700, 860].map((x, i) => (
        <Line key={i} x1={240 + (x - 240) * 0.22} y1={horizon} x2={x} y2={270} stroke="#fff" strokeOpacity={0.045} />
      ))}
      {[0.12, 0.3, 0.55, 0.85].map((f) => (
        <Line key={f} x1={0} x2={480} y1={horizon + (270 - horizon) * f} y2={horizon + (270 - horizon) * f} stroke="#fff" strokeOpacity={0.04} />
      ))}
    </G>
  );
}
function Truck({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <G transform={`translate(${x} ${y}) scale(${s})`}>
      <Ellipse cx={60} cy={44} rx={70} ry={6} fill="#000" opacity={0.4} />
      <Rect x={0} y={0} width={92} height={40} rx={3} fill="#5f7680" />
      <Rect x={92} y={10} width={30} height={30} rx={3} fill="#7b929b" />
      <Rect x={98} y={14} width={18} height={10} rx={1} fill="#2fd1bd" opacity={0.25} />
      <Circle cx={20} cy={42} r={7} fill="#1a2226" />
      <Circle cx={104} cy={42} r={7} fill="#1a2226" />
    </G>
  );
}

type Ctx = { t: number; accent: string; det: boolean; seed: number };

function Entrance({ t, accent, det }: Ctx) {
  const approach = tri(t, 16, 2);
  const cross = saw(t, 26, 9);
  return (
    <G>
      <Rect width={480} height={130} fill="#1c262a" />
      <Floor horizon={130} />
      <Rect x={176} y={18} width={128} height={112} fill="#31434a" />
      <Rect x={182} y={24} width={56} height={106} fill="#5d7882" opacity={0.75} />
      <Rect x={242} y={24} width={56} height={106} fill="#547079" opacity={0.75} />
      <Path d="M182 130 L120 270 L360 270 L298 130 Z" fill="#6f8f9a" opacity={0.1} />
      <Rect x={56} y={46} width={70} height={84} rx={2} fill="#172024" stroke="#fff" strokeOpacity={0.06} />
      <Rect x={356} y={58} width={84} height={72} rx={2} fill="#172024" stroke="#fff" strokeOpacity={0.06} />
      <Path d="M150 168 L330 168 L352 214 L128 214 Z" fill="none" stroke={accent} strokeOpacity={0.55} strokeDasharray="5 4" strokeWidth={1.2} />
      <Person x={186 + approach * 70} y={160 + approach * 40} s={0.85 + approach * 0.25} color={accent} box={det ? 'person 0.93' : undefined} />
      <Person x={-30 + cross * 540} y={238} s={1.25} color={accent} />
    </G>
  );
}
function Counter({ t, accent, det, seed }: Ctx) {
  const trays = seed > 0.5 ? [150, 236, 322] : [176, 292];
  return (
    <G>
      <Rect width={480} height={270} fill="#182024" />
      {Array.from({ length: 9 }, (_, i) => (
        <Line key={`v${i}`} x1={i * 60} x2={i * 60} y1={0} y2={270} stroke="#fff" strokeOpacity={0.035} />
      ))}
      {Array.from({ length: 5 }, (_, i) => (
        <Line key={`h${i}`} x1={0} x2={480} y1={i * 60 + 15} y2={i * 60 + 15} stroke="#fff" strokeOpacity={0.035} />
      ))}
      <Rect x={60} y={8} width={360} height={26} rx={3} fill="#232f34" />
      {[76, 130, 184, 238, 292, 346].map((x) => (
        <Rect key={x} x={x} y={13} width={44} height={16} rx={2} fill="#b98f2c" opacity={0.28} />
      ))}
      <Rect x={48} y={110} width={384} height={58} rx={5} fill="#2b3a40" stroke="#fff" strokeOpacity={0.08} />
      <Rect x={54} y={116} width={372} height={46} rx={3} fill="#33474e" opacity={0.6} />
      <Path d="M52 58 H428 V104 H52 Z" fill={accent} fillOpacity={0.05} stroke={accent} strokeOpacity={0.5} strokeDasharray="5 4" strokeWidth={1.2} />
      {trays.map((x, i) => (
        <G key={x}>
          <Rect x={x} y={124} width={46} height={30} rx={3} fill="#d9a93a" />
          <Rect x={x + 4} y={128} width={38} height={22} rx={2} fill="#f0cb6a" opacity={0.55} />
          {[0, 1, 2].map((k) => (
            <Circle key={k} cx={x + 11 + k * 12} cy={139} r={2.6} fill="#fff6d6" opacity={0.9} />
          ))}
          {det && i === 0 ? <Box x={x - 4} y={120} w={54} h={38} label="tray 0.88" color="#f0cb52" /> : null}
        </G>
      ))}
      <TopPerson x={120 + tri(t, 14, 3) * 240} y={80} color={accent} tone="#6f8f8a" box={det ? 'staff 0.95' : undefined} />
      <TopPerson x={180 + tri(t, 19, 11) * 160} y={206} color={accent} box={det ? 'person 0.91' : undefined} />
      <TopPerson x={-20 + saw(t, 30, 14) * 520} y={246} color={accent} />
    </G>
  );
}
function Safe({ t, accent, det }: Ctx) {
  return (
    <G>
      <Rect width={480} height={150} fill="#1a2327" />
      <Floor horizon={150} />
      <Rect x={270} y={28} width={150} height={122} rx={4} fill="#2a373c" stroke="#fff" strokeOpacity={0.08} />
      <Circle cx={345} cy={90} r={30} fill="#1c272b" stroke="#6d8088" strokeWidth={3} />
      {[0, 45, 90, 135].map((a) => (
        <Line key={a} x1={321} x2={369} y1={90} y2={90} stroke="#6d8088" strokeWidth={3} transform={`rotate(${a} 345 90)`} />
      ))}
      <Circle cx={345} cy={90} r={6} fill="#d9a93a" />
      {[40, 74, 108].map((y) => (
        <G key={y}>
          <Rect x={44} y={y} width={170} height={5} fill="#31434a" />
          {[52, 86, 120, 154, 184].map((x, i) => (
            <Rect key={x} x={x} y={y - 18 + (i % 2) * 4} width={24} height={18 - (i % 2) * 4} rx={1.5} fill="#27353b" />
          ))}
        </G>
      ))}
      <Path d="M236 150 H452 L474 236 H214 Z" fill="none" stroke={accent} strokeOpacity={0.5} strokeDasharray="5 4" strokeWidth={1.2} />
      <Person x={230 + tri(t, 24, 6) * 160} y={214} s={1.15} color={accent} box={det ? 'person 0.89' : undefined} />
    </G>
  );
}
function General({ t, accent, det }: Ctx) {
  return (
    <G>
      <Rect width={480} height={128} fill="#1b2529" />
      <Floor horizon={128} />
      <Rect x={30} y={24} width={110} height={66} rx={2} fill="#141c1f" stroke="#fff" strokeOpacity={0.07} />
      <Rect x={300} y={112} width={150} height={52} rx={3} fill="#2a383d" />
      <Rect x={300} y={112} width={150} height={8} rx={2} fill="#3a4c52" />
      <Rect x={338} y={82} width={44} height={30} rx={2} fill="#101619" stroke="#4a5d64" />
      <Rect x={342} y={86} width={36} height={22} fill="#2fd1bd" opacity={0.16} />
      <Rect x={172} y={52} width={46} height={76} fill="#222e33" />
      <Rect x={224} y={64} width={46} height={64} fill="#1f2a2f" />
      <Person x={260 + tri(t, 20, 4) * 120} y={198} s={1.12} color={accent} box={det ? 'person 0.92' : undefined} />
      <Person x={-30 + saw(t, 28, 17) * 540} y={244} s={1.3} color={accent} />
    </G>
  );
}
function Perimeter({ t, accent, det }: Ctx) {
  return (
    <G>
      <Rect width={480} height={110} fill="#0f1a1e" />
      <Rect x={0} y={110} width={480} height={160} fill="#151d20" />
      {Array.from({ length: 16 }, (_, i) => (
        <Line key={i} x1={i * 32} x2={i * 32} y1={60} y2={112} stroke="#5a6b72" strokeWidth={2} />
      ))}
      <Line x1={0} x2={480} y1={66} y2={66} stroke="#5a6b72" strokeWidth={2} />
      <Line x1={0} x2={480} y1={88} y2={88} stroke="#5a6b72" strokeWidth={1.5} />
      <Circle cx={420} cy={28} r={10} fill="#e9eef0" opacity={0.12} />
      <Path d="M40 150 L440 150 L470 260 L10 260 Z" fill="none" stroke={accent} strokeOpacity={0.5} strokeDasharray="5 4" strokeWidth={1.2} />
      <Person x={60 + tri(t, 22, 5) * 340} y={196} s={0.95} color={accent} box={det ? 'person 0.87' : undefined} />
    </G>
  );
}
function Anpr({ t, accent, det }: Ctx) {
  const k = saw(t, 18, 3);
  return (
    <G>
      <Rect width={480} height={100} fill="#16201f" />
      <Floor horizon={100} />
      <Rect x={0} y={150} width={480} height={4} fill="#d9a93a" opacity={0.5} />
      <Rect x={360} y={40} width={12} height={110} fill="#4a5d64" />
      <Rect x={160} y={60} width={210} height={8} rx={2} fill="#d9a93a" opacity={0.8} transform={`rotate(${k > 0.4 && k < 0.8 ? -70 : 0} 366 64)`} />
      <G>
        <Truck x={-140 + k * 520} y={150} s={1.1} />
        {det && k > 0.2 && k < 0.7 ? <Box x={-140 + k * 520 + 108} y={196} w={44} h={14} label="TN38BZ9902 0.97" color={accent} /> : null}
      </G>
    </G>
  );
}
function Dock({ t, accent, det, seed }: Ctx) {
  return (
    <G>
      <Rect width={480} height={120} fill="#1a2225" />
      <Floor horizon={120} />
      {[40, 180, 320].map((x, i) => (
        <G key={x}>
          <Rect x={x} y={30} width={120} height={90} fill="#2a363b" stroke="#fff" strokeOpacity={0.06} />
          {Array.from({ length: 7 }, (_, j) => (
            <Line key={j} x1={x} x2={x + 120} y1={36 + j * 12} y2={36 + j * 12} stroke="#fff" strokeOpacity={0.05} />
          ))}
          <SvgText x={x + 8} y={46} fontSize={10} fill="#e9eef0" opacity={0.4} fontWeight="700">{`BAY ${i + 1}`}</SvgText>
        </G>
      ))}
      {[70, 120, 210].map((x, i) => (
        <Rect key={x} x={x} y={150 + (i % 2) * 12} width={36} height={28} rx={2} fill="#9a7a4a" opacity={0.85} />
      ))}
      {seed > 0.4 ? <Truck x={300} y={128} s={0.9} /> : null}
      <Path d="M30 140 H450 V250 H30 Z" fill="none" stroke={accent} strokeOpacity={0.45} strokeDasharray="5 4" strokeWidth={1.2} />
      <Person x={90 + tri(t, 17, 2) * 220} y={220} s={1.05} color={accent} box={det ? 'no helmet 0.81' : undefined} />
      {seed > 0.6 ? (
        <G opacity={0.35 + 0.25 * tri(t, 4)}>
          <Circle cx={400} cy={90} r={24} fill="#c7d0d4" />
          <Circle cx={418} cy={70} r={18} fill="#c7d0d4" />
          <Circle cx={384} cy={66} r={14} fill="#c7d0d4" />
        </G>
      ) : null}
    </G>
  );
}

const SCENES: Record<SceneKind, (c: Ctx) => React.JSX.Element> = { entrance: Entrance, counter_overhead: Counter, safe: Safe, general: General, perimeter: Perimeter, anpr: Anpr, dock: Dock };

export function SimScene({ kind, seed = 'x', t = 0, detections = false, accent = '#2fd1bd', dim = false }: { kind: SceneKind; seed?: string; t?: number; detections?: boolean; accent?: string; dim?: boolean }) {
  const Cmp = SCENES[kind];
  return (
    <Svg viewBox="0 0 480 270" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" accessible={false}>
      <Cmp t={t} accent={accent} det={detections} seed={hash(seed)} />
      {/* CRT-ish vignette + scanlines so it reads as a camera view, not an illustration */}
      <Rect x={0} y={0} width={480} height={270} fill="#000" opacity={dim ? 0.45 : 0.08} />
      {Array.from({ length: 27 }, (_, i) => (
        <Line key={i} x1={0} x2={480} y1={i * 10} y2={i * 10} stroke="#000" strokeOpacity={0.08} />
      ))}
    </Svg>
  );
}

/** Shared low-fps clock (4 fps — reads like a CCTV sub-stream). Frozen under reduce-motion. */
export function useSceneClock(running: boolean, reduceMotion: boolean, start = 0): number {
  const [t, setT] = useState(start);
  useEffect(() => {
    if (!running || reduceMotion) return;
    const origin = Date.now() - start * 1000;
    const id = setInterval(() => setT((Date.now() - origin) / 1000), 250);
    return () => clearInterval(id);
  }, [running, reduceMotion, start]);
  return t;
}
