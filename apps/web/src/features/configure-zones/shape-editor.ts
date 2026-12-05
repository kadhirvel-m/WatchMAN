'use client';
/**
 * Headless shape editor shared by the v2 zone editor and the privacy-mask editor: polygons, rectangles and
 * 2-point lines (tripwires) in normalised 0..1 frame coordinates, with undo/redo history (gestures collapse
 * into one step), snapping (grid + other vertices) and selection. Rendering lives in ./shape-canvas.tsx.
 */
import { useCallback, useMemo, useReducer, useState } from 'react';
import type { Point } from '@/lib/api/types';
import { clamp01, distance, normalisePoint, round4 } from '@/features/zones/geometry';

export type ShapeKind = 'polygon' | 'line';
export interface BaseShape {
  id: string;
  shape: ShapeKind;
  points: Point[];
}
export type Tool = 'select' | 'polygon' | 'rect' | 'line';

interface Hist<S> {
  past: S[][];
  present: S[];
  future: S[][];
}
type Action<S> = { type: 'reset'; shapes: S[] } | { type: 'commit'; shapes: S[] } | { type: 'preview'; shapes: S[] } | { type: 'settle'; base: S[] } | { type: 'undo' } | { type: 'redo' };
const LIMIT = 100;

export function shapeHistory<S>(state: Hist<S>, a: Action<S>): Hist<S> {
  switch (a.type) {
    case 'reset':
      return { past: [], present: a.shapes, future: [] };
    case 'commit':
      if (a.shapes === state.present) return state;
      return { past: [...state.past, state.present].slice(-LIMIT), present: a.shapes, future: [] };
    case 'preview':
      return { ...state, present: a.shapes };
    case 'settle':
      if (a.base === state.present) return state;
      return { past: [...state.past, a.base].slice(-LIMIT), present: state.present, future: [] };
    case 'undo': {
      const prev = state.past[state.past.length - 1];
      return prev ? { past: state.past.slice(0, -1), present: prev, future: [state.present, ...state.future] } : state;
    }
    case 'redo': {
      const [next, ...rest] = state.future;
      return next ? { past: [...state.past, state.present], present: next, future: rest } : state;
    }
  }
}

export const GRID_STEP = 0.025;
export const SNAP_RADIUS = 0.015;

/** Snap a point to nearby vertices of other shapes first, then to the grid. */
export function snapPoint(p: Point, opts: { grid: boolean; vertices: readonly Point[] }): Point {
  let best: Point | null = null;
  let bestD = SNAP_RADIUS;
  for (const v of opts.vertices) {
    const d = distance(p, v);
    if (d < bestD) {
      best = v;
      bestD = d;
    }
  }
  if (best) return [best[0], best[1]];
  if (opts.grid) return normalisePoint(Math.round(p[0] / GRID_STEP) * GRID_STEP, Math.round(p[1] / GRID_STEP) * GRID_STEP);
  return normalisePoint(p[0], p[1]);
}

export const rectPoints = (a: Point, b: Point): Point[] => [
  [round4(Math.min(a[0], b[0])), round4(Math.min(a[1], b[1]))],
  [round4(Math.max(a[0], b[0])), round4(Math.min(a[1], b[1]))],
  [round4(Math.max(a[0], b[0])), round4(Math.max(a[1], b[1]))],
  [round4(Math.min(a[0], b[0])), round4(Math.max(a[1], b[1]))],
];

/** Insert a vertex in the middle of edge i → i+1. */
export function insertVertex(points: readonly Point[], edge: number, at?: Point): Point[] {
  const a = points[edge]!;
  const b = points[(edge + 1) % points.length]!;
  const mid: Point = at ?? [round4((a[0] + b[0]) / 2), round4((a[1] + b[1]) / 2)];
  return [...points.slice(0, edge + 1), mid, ...points.slice(edge + 1)];
}

export function nudge(points: readonly Point[], dx: number, dy: number): Point[] {
  const minX = Math.min(...points.map((p) => p[0]));
  const maxX = Math.max(...points.map((p) => p[0]));
  const minY = Math.min(...points.map((p) => p[1]));
  const maxY = Math.max(...points.map((p) => p[1]));
  const cx = Math.min(Math.max(dx, -minX), 1 - maxX);
  const cy = Math.min(Math.max(dy, -minY), 1 - maxY);
  return points.map(([x, y]) => [round4(clamp01(x + cx)), round4(clamp01(y + cy))] as Point);
}

export function newShapeId() {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `s-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** Editor state + history for a list of shapes of type S. */
export function useShapeEditor<S extends BaseShape>(initial: S[]) {
  const [hist, dispatch] = useReducer(shapeHistory<S>, { past: [], present: initial, future: [] });
  const [selected, setSelected] = useState<string | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [snap, setSnap] = useState(true);
  const [grid, setGrid] = useState(false);

  const commit = useCallback((shapes: S[]) => dispatch({ type: 'commit', shapes }), []);
  const preview = useCallback((shapes: S[]) => dispatch({ type: 'preview', shapes }), []);
  const settle = useCallback((base: S[]) => dispatch({ type: 'settle', base }), []);
  const reset = useCallback((shapes: S[]) => dispatch({ type: 'reset', shapes }), []);
  const undo = useCallback(() => dispatch({ type: 'undo' }), []);
  const redo = useCallback(() => dispatch({ type: 'redo' }), []);
  const update = useCallback((id: string, patch: Partial<S>) => commit(hist.present.map((s) => (s.id === id ? { ...s, ...patch } : s))), [commit, hist.present]);
  const remove = useCallback(
    (id: string) => {
      commit(hist.present.filter((s) => s.id !== id));
      setSelected((cur) => (cur === id ? null : cur));
    },
    [commit, hist.present],
  );

  return useMemo(
    () => ({
      shapes: hist.present,
      canUndo: hist.past.length > 0,
      canRedo: hist.future.length > 0,
      steps: hist.past.length,
      commit, preview, settle, reset, undo, redo, update, remove,
      selected, setSelected, tool, setTool, snap, setSnap, grid, setGrid,
    }),
    [hist, commit, preview, settle, reset, undo, redo, update, remove, selected, tool, snap, grid],
  );
}
export type ShapeEditor<S extends BaseShape> = ReturnType<typeof useShapeEditor<S>>;
