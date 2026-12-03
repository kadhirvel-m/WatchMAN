/**
 * Mock fixtures owned by the `dealer-tech` area. Runs once at the end of createMockDb() (and on every test DB reset).
 * Append rows to existing tables (db.alerts, db.incidents, …) or keep new tables in `areaStore(db, 'dealer-tech', init)`.
 * Keep it deterministic: derive timestamps from ctx.now and ids from ctx.id(group, n).
 */
import type { AreaSeed } from './store';

export const seed: AreaSeed = () => {};
