'use client';
import { useId, type CSSProperties, type ReactNode } from 'react';
import { useReducedMotion } from '@/lib/use-reduced-motion';

/**
 * Simulated camera scene — a designed stand-in for video where no real stream exists (mock mode,
 * styleguide). It is deliberately stylised so nobody mistakes it for footage, and every surface that
 * uses it labels itself ("Demo footage", "Snapshot mode").
 *
 * Motion is plain CSS keyframes. With `time` set, animations are paused and offset to that instant,
 * which lets the video player scrub and frame-step the scene exactly like a clip.
 */
export type SceneKind = 'entrance' | 'counter_overhead' | 'safe' | 'general' | 'perimeter' | 'anpr' | 'dock';

export function sceneKind(kind: string | null | undefined): SceneKind {
  return kind === 'entrance' || kind === 'counter_overhead' || kind === 'safe' || kind === 'perimeter' || kind === 'anpr' || kind === 'dock' ? kind : 'general';
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

interface SceneCtx {
  anim: (name: string, dur: number, offset?: number) => CSSProperties;
  accent: string;
  detections: boolean;
  seed: number;
}

const INK = '#c3cfd4';
const BODY = '#8b9aa1';

function Box({ w, h, x, y, label, color }: { w: number; h: number; x: number; y: number; label: string; color: string }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={2} fill={color} fillOpacity={0.07} stroke={color} strokeWidth={1.2} />
      <rect x={x} y={y - 11} width={label.length * 4.6 + 8} height={11} rx={2} fill={color} />
      <text x={x + 4} y={y - 3} fontSize={7.5} fontWeight={600} fill="#04110f" fontFamily="ui-monospace, monospace">
        {label}
      </text>
    </g>
  );
}

function Person({ x, y, s = 1, box, color }: { x: number; y: number; s?: number; box?: string | undefined; color: string }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${s})`}>
      <ellipse cx={0} cy={2} rx={14} ry={4} fill="#000" opacity={0.4} />
      <rect x={-9} y={-46} width={18} height={47} rx={8} fill={BODY} />
      <rect x={-9} y={-46} width={18} height={20} rx={8} fill="#a3b0b6" />
      <circle cx={0} cy={-56} r={8.5} fill={INK} />
      {box ? <Box x={-18} y={-70} w={36} h={76} label={box} color={color} /> : null}
    </g>
  );
}

function TopPerson({ x, y, box, color, tone = BODY }: { x: number; y: number; box?: string | undefined; color: string; tone?: string }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <ellipse cx={2} cy={3} rx={15} ry={10} fill="#000" opacity={0.35} />
      <ellipse cx={0} cy={0} rx={14} ry={9} fill={tone} />
      <circle cx={0} cy={0} r={6.5} fill={INK} />
      {box ? <Box x={-20} y={-16} w={40} h={32} label={box} color={color} /> : null}
    </g>
  );
}

function A({ style, children }: { style: CSSProperties; children: ReactNode }) {
  return (
    <g className="wm-sim-el" style={style}>
      {children}
    </g>
  );
}

function Floor({ horizon = 120 }: { horizon?: number }) {
  return (
    <g>
      <rect x={0} y={horizon} width={480} height={270 - horizon} fill="#12191c" />
      {[-360, -200, -60, 80, 240, 400, 560, 700, 860].map((x, i) => (
        <line key={i} x1={240 + (x - 240) * 0.22} y1={horizon} x2={x} y2={270} stroke="#fff" strokeOpacity={0.045} />
      ))}
      {[0.12, 0.3, 0.55, 0.85].map((f) => (
        <line key={f} x1={0} x2={480} y1={horizon + (270 - horizon) * f} y2={horizon + (270 - horizon) * f} stroke="#fff" strokeOpacity={0.04} />
      ))}
    </g>
  );
}

function Entrance({ anim, accent, detections }: SceneCtx) {
  return (
    <>
      <rect width={480} height={130} fill="#1c262a" />
      <Floor horizon={130} />
      <rect x={176} y={18} width={128} height={112} fill="#31434a" />
      <rect x={182} y={24} width={56} height={106} fill="#5d7882" opacity={0.75} />
      <rect x={242} y={24} width={56} height={106} fill="#547079" opacity={0.75} />
      <path d="M182 130 L120 270 L360 270 L298 130 Z" fill="#6f8f9a" opacity={0.1} />
      <rect x={56} y={46} width={70} height={84} rx={2} fill="#172024" stroke="#fff" strokeOpacity={0.06} />
      <rect x={356} y={58} width={84} height={72} rx={2} fill="#172024" stroke="#fff" strokeOpacity={0.06} />
      <path d="M150 168 L330 168 L352 214 L128 214 Z" fill="none" stroke={accent} strokeOpacity={0.55} strokeDasharray="5 4" strokeWidth={1.2} />
      <A style={anim('wm-sim-approach', 16, 2)}>
        <Person x={186} y={190} color={accent} box={detections ? 'person 0.93' : undefined} />
      </A>
      <A style={anim('wm-sim-cross-back', 26, 9)}>
        <Person x={0} y={236} s={1.25} color={accent} />
      </A>
    </>
  );
}

function Counter({ anim, accent, detections, seed }: SceneCtx) {
  const trays = seed > 0.5 ? [150, 236, 322] : [176, 292];
  return (
    <>
      <rect width={480} height={270} fill="#182024" />
      {Array.from({ length: 9 }, (_, i) => (
        <line key={i} x1={i * 60} x2={i * 60} y1={0} y2={270} stroke="#fff" strokeOpacity={0.035} />
      ))}
      {Array.from({ length: 5 }, (_, i) => (
        <line key={i} x1={0} x2={480} y1={i * 60 + 15} y2={i * 60 + 15} stroke="#fff" strokeOpacity={0.035} />
      ))}
      <rect x={60} y={8} width={360} height={26} rx={3} fill="#232f34" />
      {[76, 130, 184, 238, 292, 346].map((x) => (
        <rect key={x} x={x} y={13} width={44} height={16} rx={2} fill="#b98f2c" opacity={0.28} />
      ))}
      <rect x={48} y={110} width={384} height={58} rx={5} fill="#2b3a40" stroke="#fff" strokeOpacity={0.08} />
      <rect x={54} y={116} width={372} height={46} rx={3} fill="#33474e" opacity={0.6} />
      <path d="M52 58 H428 V104 H52 Z" fill={accent} fillOpacity={0.05} stroke={accent} strokeOpacity={0.5} strokeDasharray="5 4" strokeWidth={1.2} />
      {trays.map((x, i) => (
        <g key={x}>
          <rect x={x} y={124} width={46} height={30} rx={3} fill="#d9a93a" />
          <rect x={x + 4} y={128} width={38} height={22} rx={2} fill="#f0cb6a" opacity={0.55} />
          {[0, 1, 2].map((k) => (
            <circle key={k} cx={x + 11 + k * 12} cy={139} r={2.6} fill="#fff6d6" opacity={0.9} />
          ))}
          {detections && i === 0 ? <Box x={x - 4} y={120} w={54} h={38} label="tray 0.88" color="#f0cb52" /> : null}
        </g>
      ))}
      <A style={anim('wm-sim-pace', 14, 3)}>
        <TopPerson x={170} y={80} color={accent} tone="#6f8f8a" box={detections ? 'staff 0.95' : undefined} />
      </A>
      <A style={anim('wm-sim-pace', 19, 11)}>
        <TopPerson x={250} y={206} color={accent} box={detections ? 'person 0.91' : undefined} />
      </A>
      <A style={anim('wm-sim-cross', 30, 14)}>
        <TopPerson x={0} y={246} color={accent} />
      </A>
    </>
  );
}

function Safe({ anim, accent, detections }: SceneCtx) {
  return (
    <>
      <rect width={480} height={150} fill="#1a2327" />
      <Floor horizon={150} />
      <rect x={270} y={28} width={150} height={122} rx={4} fill="#2a373c" stroke="#fff" strokeOpacity={0.08} />
      <circle cx={345} cy={90} r={30} fill="#1c272b" stroke="#6d8088" strokeWidth={3} />
      {[0, 45, 90, 135].map((a) => (
        <line key={a} x1={345 - 24} x2={345 + 24} y1={90} y2={90} stroke="#6d8088" strokeWidth={3} transform={`rotate(${a} 345 90)`} />
      ))}
      <circle cx={345} cy={90} r={6} fill="#d9a93a" />
      {[40, 74, 108].map((y) => (
        <g key={y}>
          <rect x={44} y={y} width={170} height={5} fill="#31434a" />
          {[52, 86, 120, 154, 184].map((x, i) => (
            <rect key={x} x={x} y={y - 18 + (i % 2) * 4} width={24} height={18 - (i % 2) * 4} rx={1.5} fill="#27353b" />
          ))}
        </g>
      ))}
      <path d="M236 150 H452 L474 236 H214 Z" fill="none" stroke={accent} strokeOpacity={0.5} strokeDasharray="5 4" strokeWidth={1.2} />
      <A style={anim('wm-sim-pace', 24, 6)}>
        <Person x={250} y={214} s={1.15} color={accent} box={detections ? 'person 0.89' : undefined} />
      </A>
    </>
  );
}

function General({ anim, accent, detections }: SceneCtx) {
  return (
    <>
      <rect width={480} height={128} fill="#1b2529" />
      <Floor horizon={128} />
      <rect x={30} y={24} width={110} height={66} rx={2} fill="#141c1f" stroke="#fff" strokeOpacity={0.07} />
      <rect x={300} y={112} width={150} height={52} rx={3} fill="#2a383d" />
      <rect x={300} y={112} width={150} height={8} rx={2} fill="#3a4c52" />
      <rect x={338} y={82} width={44} height={30} rx={2} fill="#101619" stroke="#4a5d64" />
      <rect x={342} y={86} width={36} height={22} fill="#2fd1bd" opacity={0.16} />
      <rect x={172} y={52} width={46} height={76} fill="#222e33" />
      <rect x={224} y={64} width={46} height={64} fill="#1f2a2f" />
      <A style={anim('wm-sim-pace', 20, 4)}>
        <Person x={330} y={198} s={1.12} color={accent} box={detections ? 'person 0.92' : undefined} />
      </A>
      <A style={anim('wm-sim-cross', 28, 17)}>
        <Person x={0} y={244} s={1.3} color={accent} />
      </A>
    </>
  );
}

function Perimeter({ anim, accent, detections }: SceneCtx) {
  return (
    <>
      <rect width={480} height={96} fill="#1a2428" />
      <rect x={0} y={40} width={150} height={56} fill="#222d32" />
      <rect x={168} y={22} width={120} height={74} fill="#1f292e" />
      <rect x={310} y={48} width={170} height={48} fill="#232f34" />
      {[180, 206, 232, 258].map((x) => (
        <rect key={x} x={x} y={32} width={14} height={18} fill="#e8c56a" opacity={x === 206 ? 0.5 : 0.12} />
      ))}
      <rect x={0} y={96} width={480} height={174} fill="#12181b" />
      <rect x={0} y={96} width={480} height={34} fill="#1a2327" />
      {[10, 110, 210, 310, 410].map((x) => (
        <rect key={x} x={x} y={196} width={56} height={5} rx={1} fill="#fff" opacity={0.16} />
      ))}
      <path d="M0 132 H480 V152 H0 Z" fill={accent} fillOpacity={0.04} stroke={accent} strokeOpacity={0.45} strokeDasharray="5 4" strokeWidth={1.2} />
      <A style={anim('wm-sim-truck', 34, 5)}>
        <g transform="translate(0 150)">
          <ellipse cx={72} cy={62} rx={78} ry={7} fill="#000" opacity={0.4} />
          <rect x={0} y={18} width={104} height={40} rx={4} fill="#3b4c53" />
          <rect x={104} y={28} width={40} height={30} rx={4} fill="#4b5f67" />
          <rect x={112} y={32} width={24} height={12} rx={2} fill="#9fc0cc" opacity={0.5} />
          <circle cx={26} cy={60} r={8} fill="#0a0e10" />
          <circle cx={118} cy={60} r={8} fill="#0a0e10" />
          {detections ? <Box x={-6} y={8} w={158} h={64} label="vehicle 0.96" color={accent} /> : null}
        </g>
      </A>
      <A style={anim('wm-sim-cross-back', 30, 12)}>
        <Person x={0} y={128} s={0.72} color={accent} box={detections ? 'person 0.84' : undefined} />
      </A>
    </>
  );
}

function Anpr({ anim, accent, detections, seed }: SceneCtx) {
  const plate = seed > 0.5 ? 'TN 37 CK 4521' : 'TN 38 BZ 9902';
  return (
    <>
      <rect width={480} height={104} fill="#1a2428" />
      <rect x={0} y={54} width={480} height={50} fill="#20292e" />
      <rect x={0} y={104} width={480} height={166} fill="#12181b" />
      <path d="M150 104 L70 270 H410 L330 104 Z" fill="#171f23" />
      <line x1={240} y1={110} x2={240} y2={270} stroke="#fff" strokeOpacity={0.12} strokeDasharray="14 12" />
      <rect x={96} y={72} width={22} height={70} rx={2} fill="#2c3a40" />
      <rect x={98} y={64} width={18} height={12} rx={2} fill="#d9a93a" opacity={0.8} />
      <g className="wm-sim-el" style={{ ...anim('wm-sim-barrier', 30, 2), transformOrigin: '116px 100px' }}>
        <rect x={116} y={96} width={236} height={8} rx={3} fill="#c94a55" />
        {[150, 210, 270, 330].map((x) => (
          <rect key={x} x={x} y={96} width={22} height={8} fill="#e9eef0" opacity={0.9} />
        ))}
      </g>
      <path d="M176 150 H304 L330 214 H150 Z" fill="none" stroke={accent} strokeOpacity={0.5} strokeDasharray="5 4" strokeWidth={1.2} />
      <A style={anim('wm-sim-approach', 30, 18)}>
        <g transform="translate(150 96)">
          <ellipse cx={56} cy={108} rx={64} ry={8} fill="#000" opacity={0.45} />
          <rect x={6} y={0} width={100} height={64} rx={5} fill="#40535a" />
          <rect x={14} y={8} width={84} height={24} rx={3} fill="#93b4c0" opacity={0.42} />
          <rect x={0} y={60} width={112} height={40} rx={5} fill="#4c6169" />
          <rect x={10} y={68} width={18} height={10} rx={2} fill="#ffe9a8" opacity={0.85} />
          <rect x={84} y={68} width={18} height={10} rx={2} fill="#ffe9a8" opacity={0.85} />
          <rect x={30} y={80} width={52} height={14} rx={2} fill="#f3f0e2" />
          <text x={56} y={90.5} fontSize={7.6} fontWeight={700} textAnchor="middle" fill="#14181a" fontFamily="ui-monospace, monospace">
            {plate}
          </text>
          {detections ? <Box x={26} y={76} w={60} h={22} label={`plate ${plate.replace(/ /g, '')}`} color="#f0cb52" /> : null}
        </g>
      </A>
    </>
  );
}

function Dock({ anim, accent, detections }: SceneCtx) {
  return (
    <>
      <rect width={480} height={140} fill="#1a2327" />
      <Floor horizon={140} />
      {[36, 180, 324].map((x, i) => (
        <g key={x}>
          <rect x={x} y={24} width={120} height={116} rx={3} fill="#263238" stroke="#fff" strokeOpacity={0.07} />
          {i === 1 ? (
            <rect x={x + 8} y={32} width={104} height={108} fill="#0c1113" />
          ) : (
            [0, 1, 2, 3, 4, 5].map((k) => <rect key={k} x={x + 8} y={32 + k * 18} width={104} height={15} fill="#2f3e45" />)
          )}
          <rect x={x + 46} y={8} width={28} height={12} rx={2} fill="#141b1e" />
          <text x={x + 60} y={17} fontSize={8} fontWeight={700} textAnchor="middle" fill="#9fb0b8" fontFamily="ui-monospace, monospace">
            {`D${i + 1}`}
          </text>
        </g>
      ))}
      <rect x={196} y={52} width={88} height={88} rx={3} fill="#3d5058" />
      <rect x={204} y={60} width={72} height={80} fill="#1b2529" />
      {[{ x: 70, y: 176 }, { x: 104, y: 176 }, { x: 86, y: 154 }].map(({ x, y }) => (
        <g key={`${x}${y}`}>
          <rect x={x} y={y} width={32} height={22} rx={1.5} fill="#8a6d3b" opacity={0.75} />
          <line x1={x} x2={x + 32} y1={y + 11} y2={y + 11} stroke="#000" strokeOpacity={0.25} />
        </g>
      ))}
      <path d="M176 146 H304 L326 226 H154 Z" fill={accent} fillOpacity={0.04} stroke={accent} strokeOpacity={0.5} strokeDasharray="5 4" strokeWidth={1.2} />
      <A style={anim('wm-sim-pace', 17, 5)}>
        <Person x={300} y={212} s={1.1} color={accent} box={detections ? 'person 0.90' : undefined} />
      </A>
      <A style={anim('wm-sim-cross', 32, 20)}>
        <g transform="translate(0 196)">
          <ellipse cx={30} cy={50} rx={34} ry={5} fill="#000" opacity={0.4} />
          <rect x={4} y={18} width={40} height={28} rx={4} fill="#d9a93a" opacity={0.85} />
          <rect x={14} y={2} width={24} height={20} rx={3} fill="#2a373c" stroke="#d9a93a" strokeOpacity={0.6} />
          <rect x={44} y={10} width={4} height={38} fill="#6d8088" />
          <rect x={46} y={42} width={22} height={3} fill="#6d8088" />
          <circle cx={14} cy={48} r={6} fill="#0a0e10" />
          <circle cx={38} cy={48} r={6} fill="#0a0e10" />
        </g>
      </A>
    </>
  );
}

const SCENES: Record<SceneKind, (c: SceneCtx) => ReactNode> = { entrance: Entrance, counter_overhead: Counter, safe: Safe, general: General, perimeter: Perimeter, anpr: Anpr, dock: Dock };

export function SimScene({
  kind,
  seed = '',
  time,
  detections = true,
  accent = '#2fd1bd',
  dim,
  className,
}: {
  kind: SceneKind;
  /** Any stable string (camera id) — varies phase and small details between tiles. */
  seed?: string;
  /** Seconds. When set the scene is frozen at this instant (player-driven). */
  time?: number | undefined;
  detections?: boolean;
  /** Colour of detection boxes and the zone outline. */
  accent?: string;
  /** Darken + desaturate (offline / paused). */
  dim?: boolean;
  className?: string;
}) {
  const uid = useId().replace(/:/g, '');
  const reduced = useReducedMotion();
  const s = hash(seed || kind);
  const frozen = time ?? (reduced ? 6 + s * 10 : undefined);
  const anim = (name: string, dur: number, offset = 0): CSSProperties => {
    const phase = offset + s * dur;
    return frozen === undefined
      ? { animation: `${name} ${dur}s linear infinite`, animationDelay: `-${phase.toFixed(2)}s` }
      : { animation: `${name} ${dur}s linear infinite`, animationPlayState: 'paused', animationDelay: `-${((frozen + phase) % dur).toFixed(3)}s` };
  };
  const Scene = SCENES[kind];
  return (
    <svg viewBox="0 0 480 270" preserveAspectRatio="xMidYMid slice" className={className} aria-hidden focusable="false" style={dim ? { filter: 'grayscale(1) brightness(0.45)' } : undefined}>
      <defs>
        <radialGradient id={`v${uid}`} cx="50%" cy="46%" r="75%">
          <stop offset="55%" stopColor="#000" stopOpacity={0} />
          <stop offset="100%" stopColor="#000" stopOpacity={0.62} />
        </radialGradient>
        <linearGradient id={`t${uid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#7fd6ff" stopOpacity={0.05} />
          <stop offset="100%" stopColor="#0a1f24" stopOpacity={0.18} />
        </linearGradient>
        <pattern id={`l${uid}`} width="4" height="3" patternUnits="userSpaceOnUse">
          <rect width="4" height="1" fill="#000" opacity={0.16} />
        </pattern>
        <clipPath id={`c${uid}`}>
          <rect width={480} height={270} />
        </clipPath>
      </defs>
      <g clipPath={`url(#c${uid})`}>
        <Scene anim={anim} accent={accent} detections={detections} seed={s} />
        <rect width={480} height={270} fill={`url(#t${uid})`} />
        <rect width={480} height={270} fill={`url(#l${uid})`} />
        <rect width={480} height={270} fill={`url(#v${uid})`} />
        {frozen === undefined ? <rect className="wm-sim-el" width={480} height={22} fill="#fff" opacity={0.022} style={{ animation: 'wm-sim-scan 7s linear infinite', animationDelay: `-${(s * 7).toFixed(2)}s` }} /> : null}
      </g>
    </svg>
  );
}
