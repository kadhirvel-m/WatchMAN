import { describe, expect, it } from 'vitest';
import type { EditorZone as Zone, Point } from '@/lib/api/types';
import { isSelfIntersecting, MIN_ZONE_AREA, movePoint, normalisePoint, pointInPolygon, polygonArea, segmentsIntersect, toSvgPoints, translatePolygon, validateZone, validateZones } from './geometry';
import { HISTORY_LIMIT, historyReducer, initHistory } from './history';

const square: Point[] = [[0.1, 0.1], [0.5, 0.1], [0.5, 0.5], [0.1, 0.5]];
const bowtie: Point[] = [[0.1, 0.1], [0.5, 0.5], [0.5, 0.1], [0.1, 0.5]];
const zone = (id: string, polygon: Point[], name = id): Zone => ({ id, name, kind: 'counter_surface', polygon, persisted: true });

describe('zone editor geometry', () => {
  it('computes polygon area independent of winding', () => {
    expect(polygonArea(square)).toBeCloseTo(0.16);
    expect(polygonArea([...square].reverse())).toBeCloseTo(0.16);
  });

  it('detects segment intersections including touching endpoints', () => {
    expect(segmentsIntersect([0, 0], [1, 1], [0, 1], [1, 0])).toBe(true);
    expect(segmentsIntersect([0, 0], [1, 0], [0, 1], [1, 1])).toBe(false);
    expect(segmentsIntersect([0, 0], [1, 0], [1, 0], [2, 0])).toBe(true);
  });

  it('flags self-intersecting (bow-tie) polygons but not convex/concave simple ones', () => {
    expect(isSelfIntersecting(bowtie)).toBe(true);
    expect(isSelfIntersecting(square)).toBe(false);
    const concave: Point[] = [[0.1, 0.1], [0.5, 0.1], [0.3, 0.3], [0.5, 0.5], [0.1, 0.5]];
    expect(isSelfIntersecting(concave)).toBe(false);
  });

  it('point-in-polygon', () => {
    expect(pointInPolygon([0.3, 0.3], square)).toBe(true);
    expect(pointInPolygon([0.7, 0.3], square)).toBe(false);
  });

  it('normalises and clamps points to the frame with 4-dp precision', () => {
    expect(normalisePoint(1.2, -0.3)).toEqual([1, 0]);
    expect(normalisePoint(0.123456, 0.987654)).toEqual([0.1235, 0.9877]);
  });

  it('moves one vertex and keeps translated shapes inside the frame', () => {
    expect(movePoint(square, 0, [0, 0])[0]).toEqual([0, 0]);
    const moved = translatePolygon(square, 0.9, 0.9);
    expect(Math.max(...moved.map((p) => p[0]))).toBeLessThanOrEqual(1);
    expect(Math.max(...moved.map((p) => p[1]))).toBeLessThanOrEqual(1);
    expect(polygonArea(moved)).toBeCloseTo(polygonArea(square));
  });

  it('validates zones: points, crossing edges, size, bounds and names', () => {
    expect(validateZone(zone('a', square))).toEqual([]);
    expect(validateZone(zone('a', square.slice(0, 2)))).toContain('tooFewPoints');
    expect(validateZone(zone('a', bowtie))).toContain('selfIntersecting');
    const tiny: Point[] = [[0.1, 0.1], [0.11, 0.1], [0.11, 0.11]];
    expect(polygonArea(tiny)).toBeLessThan(MIN_ZONE_AREA);
    expect(validateZone(zone('a', tiny))).toContain('tooSmall');
    expect(validateZone(zone('a', [[0.1, 0.1], [1.5, 0.1], [0.5, 0.5]]))).toContain('outOfBounds');
    expect(validateZone(zone('a', square, '  '))).toContain('nameRequired');
  });

  it('flags duplicate zone names case-insensitively', () => {
    const issues = validateZones([zone('a', square, 'Counter'), zone('b', square, 'counter ')]);
    expect(issues.a).toContain('duplicateName');
    expect(issues.b).toContain('duplicateName');
  });

  it('renders SVG points in the 0..100 viewBox', () => {
    expect(toSvgPoints([[0.1, 0.2], [0.5, 1]])).toBe('10,20 50,100');
  });
});

describe('zone editor undo/redo history', () => {
  const z1 = [zone('a', square)];
  const z2 = [...z1, zone('b', square)];
  const z3 = [zone('b', square)];

  it('commit → undo → redo round-trips and new commits clear the redo stack', () => {
    let h = initHistory([]);
    h = historyReducer(h, { type: 'commit', zones: z1 });
    h = historyReducer(h, { type: 'commit', zones: z2 });
    h = historyReducer(h, { type: 'undo' });
    expect(h.present).toBe(z1);
    h = historyReducer(h, { type: 'redo' });
    expect(h.present).toBe(z2);
    h = historyReducer(h, { type: 'undo' });
    h = historyReducer(h, { type: 'commit', zones: z3 });
    expect(h.future).toEqual([]);
    expect(historyReducer(h, { type: 'redo' })).toBe(h);
  });

  it('undo on empty history is a no-op', () => {
    const h = initHistory(z1);
    expect(historyReducer(h, { type: 'undo' })).toBe(h);
  });

  it('a drag gesture (many previews) becomes a single undo step', () => {
    let h = initHistory(z1);
    const base = h.present;
    for (let i = 0; i < 10; i++) h = historyReducer(h, { type: 'preview', zones: [zone('a', translatePolygon(square, i / 100, 0))] });
    expect(h.past).toHaveLength(0);
    h = historyReducer(h, { type: 'settle', base });
    expect(h.past).toHaveLength(1);
    expect(historyReducer(h, { type: 'undo' }).present).toBe(z1);
  });

  it('caps history length', () => {
    let h = initHistory([]);
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) h = historyReducer(h, { type: 'commit', zones: [zone(String(i), square)] });
    expect(h.past.length).toBe(HISTORY_LIMIT);
  });

  it('reset clears all history (after save / rollback)', () => {
    let h = historyReducer(initHistory([]), { type: 'commit', zones: z1 });
    h = historyReducer(h, { type: 'reset', zones: z2 });
    expect(h).toEqual({ past: [], present: z2, future: [] });
  });
});
