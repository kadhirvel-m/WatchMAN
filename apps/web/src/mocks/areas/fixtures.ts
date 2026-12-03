/** Runs every area's seed in a fixed order at the end of createMockDb(). Builders never edit this file. */
import type { MockDb } from '../fixtures';
import type { SeedCtx } from './store';
import { seed as platform } from './platform.fixtures';
import { seed as authShared } from './auth-shared.fixtures';
import { seed as monitor } from './monitor.fixtures';
import { seed as configure } from './configure.fixtures';
import { seed as org } from './org.fixtures';
import { seed as admin } from './admin.fixtures';
import { seed as dealerTech } from './dealer-tech.fixtures';

export function seedAreas(db: MockDb, ctx: SeedCtx): void {
  for (const seed of [platform, authShared, monitor, configure, org, admin, dealerTech]) seed(db, ctx);
}
