'use client';
/**
 * SVG drawing surface over a camera snapshot for ./shape-editor.ts. Pointer: click to add polygon points
 * (click the first point / double-click / Enter closes), drag for rectangles, two clicks for lines; in
 * select mode drag a shape or its corners, double-click an edge to add a corner. Keyboard: every corner of
 * the selected shape is focusable and moves with the arrow keys (Shift = bigger steps); Esc cancels drawing,
 * Backspace removes the last point. Coordinates are normalised (0..1) and rendered in a 0..100 viewBox.
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { Point } from '@/lib/api/types';
import { cn } from '@/lib/utils';
import { distance, movePoint, normalisePoint, toSvgPoints } from '@/features/zones/geometry';
import { GRID_STEP, insertVertex, nudge, rectPoints, snapPoint, type BaseShape, type ShapeEditor, type ShapeKind } from './shape-editor';

const CLOSE_RADIUS = 0.025;
type Drag = { kind: 'vertex'; id: string; index: number; base: BaseShape[] } | { kind: 'shape'; id: string; start: Point; base: BaseShape[]; original: Point[] } | null;

export interface ShapeCanvasProps<S extends BaseShape> {
  ed: ShapeEditor<S>;
  colorOf: (s: S) => string;
  labelOf: (s: S) => string;
  directionOf?: (s: S) => 'in' | 'out' | 'both' | null | undefined;
  dimmedOf?: (s: S) => boolean;
  /** Privacy masks render as opaque blocks. */
  masks?: boolean;
  readOnly?: boolean;
  snapshotUrl?: string | null;
  snapshotAlt: string;
  canvasLabel: string;
  vertexLabel: (s: S, index: number, p: Point) => string;
  onCreate: (kind: ShapeKind, points: Point[]) => void;
  testId?: string;
  className?: string;
}

export function ShapeCanvas<S extends BaseShape>({ ed, colorOf, labelOf, directionOf, dimmedOf, masks, readOnly, snapshotUrl, snapshotAlt, canvasLabel, vertexLabel, onCreate, testId = 'zone-canvas', className }: ShapeCanvasProps<S>) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [drawing, setDrawing] = useState<Point[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [drag, setDrag] = useState<Drag>(null);
  const [rectStart, setRectStart] = useState<Point | null>(null);
  const { shapes, tool, selected } = ed;
  const drawingTool = tool !== 'select' && !readOnly;

  // Leaving a drawing tool drops the in-progress shape.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- switching tools must drop the half-drawn shape
    setDrawing([]);
    setRectStart(null);
  }, [tool]);

  const others = (exceptId?: string) => shapes.filter((s) => s.id !== exceptId).flatMap((s) => s.points);
  const toPoint = (e: { clientX: number; clientY: number }, exceptId?: string): Point => {
    const r = svgRef.current!.getBoundingClientRect();
    const raw = normalisePoint((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    return ed.snap ? snapPoint(raw, { grid: true, vertices: [...others(exceptId), ...drawing] }) : raw;
  };

  const finishPolygon = (pts: Point[]) => {
    if (pts.length >= 3) onCreate('polygon', pts);
    setDrawing([]);
  };

  // Drawing keys (Enter / Esc / Backspace) while a shape is in progress.
  useEffect(() => {
    if (!drawing.length && !rectStart) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDrawing([]);
        setRectStart(null);
      } else if (e.key === 'Enter' && tool === 'polygon') {
        e.preventDefault();
        finishPolygon(drawing);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        setDrawing((d) => d.slice(0, -1));
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- finishPolygon closes over the latest drawing
  }, [drawing, rectStart, tool]);

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (readOnly || e.button !== 0) return;
    const p = toPoint(e);
    if (tool === 'polygon') {
      if (drawing.length >= 3 && distance(p, drawing[0]!) <= CLOSE_RADIUS) finishPolygon(drawing);
      else if (drawing.length < 32) setDrawing((d) => [...d, p]);
      return;
    }
    if (tool === 'line') {
      if (drawing.length === 1) {
        if (distance(p, drawing[0]!) > 0.01) onCreate('line', [drawing[0]!, p]);
        setDrawing([]);
      } else setDrawing([p]);
      return;
    }
    if (tool === 'rect') {
      setRectStart(p);
      svgRef.current?.setPointerCapture?.(e.pointerId);
      return;
    }
    // select: clicking empty space clears the selection
    if (e.target === svgRef.current || (e.target as Element).getAttribute('data-bg') === '1') ed.setSelected(null);
  };

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (drawingTool) setCursor(toPoint(e));
    if (!drag) return;
    if (drag.kind === 'vertex') {
      const p = toPoint(e, drag.id);
      ed.preview(shapes.map((s) => (s.id === drag.id ? { ...s, points: movePoint(s.points, drag.index, p) } : s)));
    } else {
      const r = svgRef.current!.getBoundingClientRect();
      const now: Point = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
      const pts = nudge(drag.original, now[0] - drag.start[0], now[1] - drag.start[1]);
      ed.preview(shapes.map((s) => (s.id === drag.id ? { ...s, points: pts } : s)));
    }
  };

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (rectStart && tool === 'rect') {
      const p = toPoint(e);
      if (Math.abs(p[0] - rectStart[0]) > 0.01 && Math.abs(p[1] - rectStart[1]) > 0.01) onCreate('polygon', rectPoints(rectStart, p));
      setRectStart(null);
    }
    if (drag) {
      ed.settle(drag.base as S[]);
      setDrag(null);
    }
  };

  const startShapeDrag = (e: ReactPointerEvent, s: S) => {
    if (tool !== 'select') return;
    e.stopPropagation();
    ed.setSelected(s.id);
    if (readOnly) return;
    const r = svgRef.current!.getBoundingClientRect();
    setDrag({ kind: 'shape', id: s.id, start: [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height], base: shapes, original: s.points });
    svgRef.current?.setPointerCapture?.(e.pointerId);
  };
  const startVertexDrag = (e: ReactPointerEvent, s: S, index: number) => {
    if (readOnly || tool !== 'select') return;
    e.stopPropagation();
    setDrag({ kind: 'vertex', id: s.id, index, base: shapes });
    svgRef.current?.setPointerCapture?.(e.pointerId);
  };
  const onVertexKey = (e: ReactKeyboardEvent, s: S, index: number) => {
    if (readOnly) return;
    const step = e.shiftKey ? 0.02 : 0.005;
    const d: Record<string, Point> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const delta = d[e.key];
    if (delta) {
      e.preventDefault();
      e.stopPropagation();
      const p = s.points[index]!;
      ed.update(s.id, { points: movePoint(s.points, index, [p[0] + delta[0], p[1] + delta[1]]) } as Partial<S>);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.shape === 'polygon' && s.points.length > 3) {
      e.preventDefault();
      e.stopPropagation();
      ed.update(s.id, { points: s.points.filter((_, i) => i !== index) } as Partial<S>);
    }
  };

  const sel = shapes.find((s) => s.id === selected);
  const previewPts = tool === 'rect' && rectStart && cursor ? rectPoints(rectStart, cursor) : drawing.length && cursor ? [...drawing, cursor] : drawing;

  return (
    <div className={cn('relative aspect-video w-full overflow-hidden rounded-lg border border-border bg-black', className)}>
      {snapshotUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- signed / data URLs from the gateway
        <img src={snapshotUrl} alt={snapshotAlt} className="absolute inset-0 size-full select-none object-cover" draggable={false} />
      ) : (
        <div role="img" aria-label={snapshotAlt} className="absolute inset-0 bg-[linear-gradient(160deg,#334048,#11181d)]" />
      )}
      <svg
        ref={svgRef}
        data-testid={testId}
        role="application"
        aria-label={canvasLabel}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        className={cn('absolute inset-0 size-full touch-none', drawingTool ? 'cursor-crosshair' : 'cursor-default')}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={() => setCursor(null)}
        onDoubleClick={() => tool === 'polygon' && finishPolygon(drawing)}
      >
        <rect data-bg="1" x="0" y="0" width="100" height="100" fill="transparent" />
        {ed.grid ? (
          <g aria-hidden pointerEvents="none" stroke="white" strokeOpacity="0.12" strokeWidth="0.1">
            {Array.from({ length: Math.round(1 / GRID_STEP) - 1 }, (_, i) => (i + 1) * GRID_STEP * 100).map((v) => (
              <g key={v}>
                <line x1={v} y1="0" x2={v} y2="100" />
                <line x1="0" y1={v} x2="100" y2={v} />
              </g>
            ))}
          </g>
        ) : null}
        {shapes.map((s) => {
          const color = colorOf(s);
          const isSel = s.id === selected;
          const dim = dimmedOf?.(s);
          if (s.shape === 'line' && s.points.length === 2) {
            const [a, b] = s.points as [Point, Point];
            const mx = ((a[0] + b[0]) / 2) * 100;
            const my = ((a[1] + b[1]) / 2) * 100;
            const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            const nx = (-(b[1] - a[1]) / len) * 5;
            const ny = ((b[0] - a[0]) / len) * 5;
            const dir = directionOf?.(s) ?? 'both';
            return (
              <g key={s.id} opacity={dim ? 0.45 : 1} onPointerDown={(e) => startShapeDrag(e, s)} className={tool === 'select' ? 'cursor-move' : undefined}>
                <line x1={a[0] * 100} y1={a[1] * 100} x2={b[0] * 100} y2={b[1] * 100} stroke="transparent" strokeWidth="4" vectorEffect="non-scaling-stroke" />
                <line x1={a[0] * 100} y1={a[1] * 100} x2={b[0] * 100} y2={b[1] * 100} stroke={color} strokeWidth={isSel ? 3.5 : 2.5} strokeDasharray={isSel ? undefined : '6 3'} vectorEffect="non-scaling-stroke" />
                {dir !== 'out' ? <Arrow x1={mx} y1={my} x2={mx + nx} y2={my + ny} color={color} /> : null}
                {dir !== 'in' ? <Arrow x1={mx} y1={my} x2={mx - nx} y2={my - ny} color={color} /> : null}
                <text x={a[0] * 100 + 0.8} y={a[1] * 100 - 1.2} fontSize="2.6" fill="white" stroke="black" strokeWidth="0.25" paintOrder="stroke" pointerEvents="none">
                  {labelOf(s)}
                </text>
              </g>
            );
          }
          return (
            <g key={s.id} opacity={dim ? 0.45 : 1}>
              <polygon
                points={toSvgPoints(s.points)}
                fill={masks ? '#000' : color}
                fillOpacity={masks ? 0.88 : isSel ? 0.32 : 0.2}
                stroke={masks ? (isSel ? '#fbbf24' : '#e5e7eb') : color}
                strokeWidth={isSel ? 2.5 : 1.5}
                strokeDasharray={masks && !isSel ? '4 3' : undefined}
                vectorEffect="non-scaling-stroke"
                className={tool === 'select' ? 'cursor-move' : undefined}
                onPointerDown={(e) => startShapeDrag(e, s)}
              />
              <text x={Math.min(...s.points.map((p) => p[0])) * 100 + 0.8} y={Math.min(...s.points.map((p) => p[1])) * 100 + 3.4} fontSize="2.6" fill="white" stroke="black" strokeWidth="0.25" paintOrder="stroke" pointerEvents="none">
                {labelOf(s)}
              </text>
            </g>
          );
        })}
        {sel && !readOnly && tool === 'select' ? (
          <g>
            {sel.shape === 'polygon'
              ? sel.points.map((p, i) => {
                  const q = sel.points[(i + 1) % sel.points.length]!;
                  return (
                    <circle
                      key={`m${i}`}
                      cx={((p[0] + q[0]) / 2) * 100}
                      cy={((p[1] + q[1]) / 2) * 100}
                      r="0.7"
                      fill="white"
                      fillOpacity="0.55"
                      className="cursor-copy"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        if (sel.points.length < 32) ed.update(sel.id, { points: insertVertex(sel.points, i) } as Partial<S>);
                      }}
                    />
                  );
                })
              : null}
            {sel.points.map((p, i) => (
              <circle
                key={`v${i}`}
                cx={p[0] * 100}
                cy={p[1] * 100}
                r="1.2"
                tabIndex={0}
                role="button"
                aria-label={vertexLabel(sel, i, p)}
                fill="white"
                stroke={colorOf(sel)}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
                className="cursor-grab outline-none focus-visible:fill-[var(--primary)]"
                onPointerDown={(e) => startVertexDrag(e, sel, i)}
                onKeyDown={(e) => onVertexKey(e, sel, i)}
              />
            ))}
          </g>
        ) : null}
        {previewPts.length ? (
          <g pointerEvents="none">
            <polyline points={toSvgPoints(previewPts)} fill={tool === 'rect' ? 'white' : 'none'} fillOpacity="0.12" stroke="white" strokeWidth="2" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
            {drawing.map((p, i) => (
              <circle key={i} cx={p[0] * 100} cy={p[1] * 100} r={i === 0 && drawing.length >= 3 ? 1.6 : 0.9} fill={i === 0 ? '#fbbf24' : 'white'} />
            ))}
          </g>
        ) : null}
      </svg>
    </div>
  );
}

function Arrow({ x1, y1, x2, y2, color }: { x1: number; y1: number; x2: number; y2: number; color: string }) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const h = 1.6;
  const p1 = `${x2 - h * Math.cos(ang - 0.5)},${y2 - h * Math.sin(ang - 0.5)}`;
  const p2 = `${x2 - h * Math.cos(ang + 0.5)},${y2 - h * Math.sin(ang + 0.5)}`;
  return (
    <g pointerEvents="none">
      <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={color} strokeWidth="2" vectorEffect="non-scaling-stroke" />
      <polygon points={`${x2},${y2} ${p1} ${p2}`} fill={color} />
    </g>
  );
}
