/**
 * Seed context and per-area store for UI v2 mock fixtures. Deliberately free of value imports from
 * ../fixtures or ../kit so area fixture files can be imported while the mock DB is being created.
 */
import type { MockDb } from '../fixtures';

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
