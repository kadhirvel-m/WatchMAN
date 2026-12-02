import type { EditorZone as Zone, Point } from '@/lib/api/types';

export const MIN_ZONE_AREA = 0.0005; // 0.05% of the frame
export const MAX_POINTS = 32;

export const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
export const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

export function normalisePoint(x: number, y: number): Point {
  return [round4(clamp01(x)), round4(clamp01(y))];
}

/** Absolute polygon area (shoelace) in normalised units (0..1). */
export function polygonArea(poly: readonly Point[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i]!;
    const [x2, y2] = poly[(i + 1) % poly.length]!;
    s += x1 * y2 - x2 * y1;
  }
  return Math.abs(s) / 2;
}

function orient(a: Point, b: Point, c: Point): number {
  const v = (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
  if (Math.abs(v) < 1e-12) return 0;
  return v > 0 ? 1 : 2;
}
function onSegment(a: Point, b: Point, c: Point): boolean {
  return Math.min(a[0], c[0]) <= b[0] && b[0] <= Math.max(a[0], c[0]) && Math.min(a[1], c[1]) <= b[1] && b[1] <= Math.max(a[1], c[1]);
}

/** True when segment p1-p2 intersects segment p3-p4 (including touching / collinear overlap). */
export function segmentsIntersect(p1: Point, p2: Point, p3: Point, p4: Point): boolean {
  const o1 = orient(p1, p2, p3);
  const o2 = orient(p1, p2, p4);
  const o3 = orient(p3, p4, p1);
  const o4 = orient(p3, p4, p2);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p3, p2)) return true;
  if (o2 === 0 && onSegment(p1, p4, p2)) return true;
  if (o3 === 0 && onSegment(p3, p1, p4)) return true;
  if (o4 === 0 && onSegment(p3, p2, p4)) return true;
  return false;
}

/** Detects any crossing between non-adjacent edges of a closed polygon. */
export function isSelfIntersecting(poly: readonly Point[]): boolean {
  const n = poly.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a1 = poly[i]!;
    const a2 = poly[(i + 1) % n]!;
    for (let j = i + 1; j < n; j++) {
      // skip adjacent edges (they share a vertex)
      if (j === i || (j + 1) % n === i || (i + 1) % n === j) continue;
      if (segmentsIntersect(a1, a2, poly[j]!, poly[(j + 1) % n]!)) return true;
    }
  }
  return false;
}

/** Ray-casting point-in-polygon test. */
export function pointInPolygon(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

export function movePoint(poly: readonly Point[], index: number, to: Point): Point[] {
  return poly.map((p, i) => (i === index ? normalisePoint(to[0], to[1]) : p));
}

export function translatePolygon(poly: readonly Point[], dx: number, dy: number): Point[] {
  // keep the whole shape inside the frame
  const minX = Math.min(...poly.map((p) => p[0]));
  const maxX = Math.max(...poly.map((p) => p[0]));
  const minY = Math.min(...poly.map((p) => p[1]));
  const maxY = Math.max(...poly.map((p) => p[1]));
  const cdx = Math.min(Math.max(dx, -minX), 1 - maxX);
  const cdy = Math.min(Math.max(dy, -minY), 1 - maxY);
  return poly.map(([x, y]) => normalisePoint(x + cdx, y + cdy));
}

export type ZoneIssue = 'tooFewPoints' | 'tooManyPoints' | 'selfIntersecting' | 'tooSmall' | 'outOfBounds' | 'nameRequired' | 'duplicateName';

export function validateZone(zone: Pick<Zone, 'name' | 'polygon'>): ZoneIssue[] {
  const issues: ZoneIssue[] = [];
  if (!zone.name.trim()) issues.push('nameRequired');
  if (zone.polygon.length < 3) issues.push('tooFewPoints');
  if (zone.polygon.length > MAX_POINTS) issues.push('tooManyPoints');
  if (zone.polygon.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1)) issues.push('outOfBounds');
  if (zone.polygon.length >= 3) {
    if (isSelfIntersecting(zone.polygon)) issues.push('selfIntersecting');
    if (polygonArea(zone.polygon) < MIN_ZONE_AREA) issues.push('tooSmall');
  }
  return issues;
}

export function validateZones(zones: readonly Pick<Zone, 'id' | 'name' | 'polygon'>[]): Record<string, ZoneIssue[]> {
  const out: Record<string, ZoneIssue[]> = {};
  const names = new Map<string, number>();
  zones.forEach((z) => names.set(z.name.trim().toLowerCase(), (names.get(z.name.trim().toLowerCase()) ?? 0) + 1));
  zones.forEach((z) => {
    const issues = validateZone(z);
    if (z.name.trim() && (names.get(z.name.trim().toLowerCase()) ?? 0) > 1) issues.push('duplicateName');
    if (issues.length) out[z.id] = issues;
  });
  return out;
}

export function toSvgPoints(poly: readonly Point[]): string {
  return poly.map(([x, y]) => `${x * 100},${y * 100}`).join(' ');
}
