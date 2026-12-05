/**
 * Seed context and per-area store for UI v2 mock fixtures. Deliberately free of value imports from
 * ../fixtures or ../kit so area fixture files can be imported while the mock DB is being created.
 */
import type { MockDb } from '../fixtures';

/**
 * Deterministic mock UUID for (group, n). Core groups (< 1000) keep the historical `8ggg` clock-seq segment; area
 * groups (8000–9999, see docs/ui-rebuild/SCREENS.md §3) are written as-is, which is already 4 hex digits with the RFC
 * 4122 variant (8/9), so every id is a valid UUID v4 shape.
 */
export function mockId(group: number, n: number): string {
  if (!Number.isInteger(group) || group < 0 || (group >= 1000 && (group < 8000 || group > 9999))) throw new Error(`mock id group ${group} is outside 0–999 / 8000–9999`);
  const seg = group < 1000 ? `8${String(group).padStart(3, '0')}` : String(group);
  return `00000000-0000-4000-${seg}-${String(n).padStart(12, '0')}`;
}

/** Stable ids and anchors handed to every area seed (same values as src/mocks/fixtures.ts). */
export interface SeedCtx {
  /** Epoch ms the DB was created at; derive timestamps from it so data moves with "now". */
  now: number;
  /** Deterministic UUID: id(group, n). Pick a group number reserved for your area (see docs/ui-rebuild/SCREENS.md). */
  id: (group: number, n: number) => string;
  tenants: { lakshmi: string; kaveri: string; murugan: string; freight: string };
  dealer: string;
  sites: { tnagar: string; mylapore: string; peelamedu: string; hosur: string };
}

/** Seeds one area's rows into the mock DB (append to existing tables or fill `areaStore`). Must be deterministic. */
export type AreaSeed = (db: MockDb, ctx: SeedCtx) => void;

/**
 * Typed per-area table storage inside the mock DB (`db.ext[key]`), created on first use. Use it for rows of
 * resources the core MockDb has no table for, e.g.
 *   const store = areaStore(db, 'monitor', () => ({ cases: [] as T.Incident[] }));
 */
export function areaStore<S extends object>(db: MockDb, key: string, init: () => S): S {
  const existing = db.ext[key] as S | undefined;
  if (existing) return existing;
  const fresh = init();
  db.ext[key] = fresh;
  return fresh;
}
