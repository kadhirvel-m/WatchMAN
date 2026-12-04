/**
 * Zone model for the v2 editor: polygons and tripwire lines with a kind, direction (lines), purpose
 * (shutter ROI / tray, stored in `attributes.purpose`) and enabled flag; templates; save diff with If-Match.
 */
import { del, patch, post } from '@/lib/api/client';
import { asPolygon, asRecord, asString } from '@/lib/api/json';
import { ZONE_KINDS, type Point, type ZoneKind } from '@/lib/api/types';
import { isSelfIntersecting, MAX_POINTS, polygonArea, MIN_ZONE_AREA } from '@/features/zones/geometry';
import { newShapeId, type BaseShape } from './shape-editor';

export const KIND_COLORS: Record<ZoneKind, string> = {
  entrance: '#a855f7', door_line: '#c084fc', counter_staff: '#22c55e', counter_customer: '#3b82f6', counter_surface: '#f59e0b', safe: '#ef4444',
  workshop: '#f97316', restricted: '#dc2626', staff_area: '#16a34a', gate_lane: '#eab308', gate_line: '#facc15', dock: '#14b8a6', dock_door_line: '#2dd4bf',
  yard: '#84cc16', parking: '#64748b', walkway: '#38bdf8', perimeter: '#f43f5e', custom: '#94a3b8',
};
export const LINE_KINDS: readonly ZoneKind[] = ['door_line', 'gate_line', 'dock_door_line', 'perimeter', 'custom'];
export const PURPOSES = ['none', 'shutter_roi', 'tray', 'cash_drawer'] as const;
export type Purpose = (typeof PURPOSES)[number];
export type Direction = 'in' | 'out' | 'both';

export interface ZoneShape extends BaseShape {
  name: string;
  kind: ZoneKind;
  direction: Direction;
  purpose: Purpose;
  enabled: boolean;
  persisted: boolean;
  version: number | null;
}

const isKind = (k: unknown): k is ZoneKind => (ZONE_KINDS as readonly unknown[]).includes(k);
const isPurpose = (p: unknown): p is Purpose => (PURPOSES as readonly unknown[]).includes(p);

type ZoneRow = { id?: string | null; name?: string | null; kind?: string | null; polygon?: unknown; shape_type?: string | null; direction?: string | null; attributes?: unknown; enabled?: boolean | null; version?: number | null };

export function toShapes(rows: readonly ZoneRow[]): ZoneShape[] {
  return rows
    .filter((z) => z.id)
    .map((z) => {
      const purpose = asString(asRecord(z.attributes).purpose);
      const dir = z.direction;
      return {
        id: z.id!,
        shape: z.shape_type === 'line' ? 'line' : 'polygon',
        points: asPolygon(z.polygon),
        name: z.name ?? '',
        kind: isKind(z.kind) ? z.kind : 'custom',
        direction: dir === 'in' || dir === 'out' ? dir : 'both',
        purpose: isPurpose(purpose) ? purpose : 'none',
        enabled: z.enabled ?? true,
        persisted: true,
        version: z.version ?? null,
      } satisfies ZoneShape;
    });
}

export type ShapeIssue = 'nameRequired' | 'duplicateName' | 'tooFewPoints' | 'tooManyPoints' | 'selfIntersecting' | 'tooSmall' | 'lineTooShort';

export function validateShapes(shapes: readonly ZoneShape[]): Record<string, ShapeIssue[]> {
  const out: Record<string, ShapeIssue[]> = {};
  const names = new Map<string, number>();
  for (const s of shapes) names.set(s.name.trim().toLowerCase(), (names.get(s.name.trim().toLowerCase()) ?? 0) + 1);
  for (const s of shapes) {
    const issues: ShapeIssue[] = [];
    if (!s.name.trim()) issues.push('nameRequired');
    else if ((names.get(s.name.trim().toLowerCase()) ?? 0) > 1) issues.push('duplicateName');
    if (s.shape === 'line') {
      if (s.points.length !== 2 || Math.hypot(s.points[1]![0] - s.points[0]![0], s.points[1]![1] - s.points[0]![1]) < 0.02) issues.push('lineTooShort');
    } else {
      if (s.points.length < 3) issues.push('tooFewPoints');
      else if (s.points.length > MAX_POINTS) issues.push('tooManyPoints');
      else if (isSelfIntersecting(s.points)) issues.push('selfIntersecting');
      else if (polygonArea(s.points) < MIN_ZONE_AREA) issues.push('tooSmall');
    }
    if (issues.length) out[s.id] = issues;
  }
  return out;
}

export function makeZone(kind: ZoneKind, shape: 'polygon' | 'line', points: Point[], name: string, extra: Partial<ZoneShape> = {}): ZoneShape {
  return { id: newShapeId(), shape, points, name, kind, direction: 'both', purpose: 'none', enabled: true, persisted: false, version: null, ...extra };
}

// ---------------------------------------------------------------------------------------------------
// Templates (normalised frame coordinates; names are message keys resolved by the editor)
// ---------------------------------------------------------------------------------------------------
export interface TemplatePart {
  nameKey: string;
  kind: ZoneKind;
  shape: 'polygon' | 'line';
  points: Point[];
  direction?: Direction;
  purpose?: Purpose;
}
export interface ZoneTemplate {
  key: string;
  vertical: 'jewellery' | 'logistics' | 'any';
  parts: TemplatePart[];
}
const box = (x1: number, y1: number, x2: number, y2: number): Point[] => [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];

export const TEMPLATES: ZoneTemplate[] = [
  {
    key: 'counter',
    vertical: 'jewellery',
    parts: [
      { nameKey: 'counterTop', kind: 'counter_surface', shape: 'polygon', points: [[0.18, 0.52], [0.82, 0.52], [0.9, 0.68], [0.1, 0.68]] },
      { nameKey: 'staffSide', kind: 'counter_staff', shape: 'polygon', points: box(0.12, 0.1, 0.88, 0.5) },
      { nameKey: 'customerSide', kind: 'counter_customer', shape: 'polygon', points: box(0.05, 0.7, 0.95, 0.97) },
    ],
  },
  {
    key: 'tray',
    vertical: 'jewellery',
    parts: [{ nameKey: 'trayZone', kind: 'counter_surface', shape: 'polygon', points: box(0.38, 0.55, 0.62, 0.68), purpose: 'tray' }],
  },
  {
    key: 'safe',
    vertical: 'jewellery',
    parts: [
      { nameKey: 'safeZone', kind: 'safe', shape: 'polygon', points: box(0.6, 0.2, 0.92, 0.85) },
      { nameKey: 'safeDoor', kind: 'door_line', shape: 'line', points: [[0.55, 0.9], [0.95, 0.9]], direction: 'in' },
    ],
  },
  {
    key: 'shutter',
    vertical: 'any',
    parts: [{ nameKey: 'shutterRoi', kind: 'custom', shape: 'polygon', points: box(0.08, 0.06, 0.92, 0.3), purpose: 'shutter_roi' }],
  },
  {
    key: 'entrance',
    vertical: 'any',
    parts: [
      { nameKey: 'entranceArea', kind: 'entrance', shape: 'polygon', points: box(0.3, 0.3, 0.7, 0.85) },
      { nameKey: 'doorLine', kind: 'door_line', shape: 'line', points: [[0.28, 0.88], [0.72, 0.88]], direction: 'in' },
    ],
  },
  {
    key: 'dock',
    vertical: 'logistics',
    parts: [
      { nameKey: 'dockBay', kind: 'dock', shape: 'polygon', points: box(0.15, 0.25, 0.85, 0.8) },
      { nameKey: 'dockDoor', kind: 'dock_door_line', shape: 'line', points: [[0.15, 0.22], [0.85, 0.22]], direction: 'both' },
    ],
  },
  {
    key: 'gate',
    vertical: 'logistics',
    parts: [
      { nameKey: 'gateLane', kind: 'gate_lane', shape: 'polygon', points: [[0.35, 0.15], [0.65, 0.15], [0.85, 0.95], [0.15, 0.95]] },
      { nameKey: 'gateLine', kind: 'gate_line', shape: 'line', points: [[0.25, 0.6], [0.75, 0.6]], direction: 'in' },
    ],
  },
];

// ---------------------------------------------------------------------------------------------------
// Save: deletes, creates and If-Match updates, in that order
// ---------------------------------------------------------------------------------------------------
function body(z: ZoneShape) {
  return {
    name: z.name.trim(),
    kind: z.kind,
    polygon: z.points.map(([x, y]) => [x, y]),
    shape_type: z.shape,
    direction: z.shape === 'line' ? z.direction : null,
    enabled: z.enabled,
    attributes: (z.purpose === 'none' ? {} : { purpose: z.purpose }) as Record<string, never>,
  };
}
const changed = (a: ZoneShape, b: ZoneShape) => JSON.stringify(body(a)) !== JSON.stringify(body(b));

export interface SaveResult {
  created: number;
  updated: number;
  deleted: number;
}

export async function saveZones(camera: { id: string; siteId: string }, before: readonly ZoneShape[], after: readonly ZoneShape[]): Promise<SaveResult> {
  const prev = new Map(before.filter((z) => z.persisted).map((z) => [z.id, z]));
  const keep = new Set(after.filter((z) => z.persisted).map((z) => z.id));
  const res: SaveResult = { created: 0, updated: 0, deleted: 0 };
  for (const z of before) {
    if (z.persisted && !keep.has(z.id)) {
      await del('/zones/{id}', { params: { id: z.id } });
      res.deleted++;
    }
  }
  for (const z of after) {
    const old = prev.get(z.id);
    if (!z.persisted) {
      await post('/zones', { body: { camera_id: camera.id, site_id: camera.siteId, ...body(z) } });
      res.created++;
    } else if (old && changed(old, z)) {
      const { shape_type, ...rest } = body(z);
      await patch('/zones/{id}', { params: { id: z.id }, body: { ...rest, shape_type }, ...(z.version ? { headers: { 'If-Match': String(z.version) } } : {}) });
      res.updated++;
    }
  }
  return res;
}

/** Copy zones (as new zones) to another camera. */
export async function copyZonesTo(target: { id: string; siteId: string }, zones: readonly ZoneShape[]) {
  for (const z of zones) await post('/zones', { body: { camera_id: target.id, site_id: target.siteId, ...body(z) } });
}

export const countChanges = (before: readonly ZoneShape[], after: readonly ZoneShape[]) => {
  const prev = new Map(before.map((z) => [z.id, z]));
  const ids = new Set(after.map((z) => z.id));
  let n = before.filter((z) => !ids.has(z.id)).length;
  for (const z of after) {
    const o = prev.get(z.id);
    if (!o || changed(o, z)) n++;
  }
  return n;
};
