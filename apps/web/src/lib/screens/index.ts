/**
 * The UI v2 screen registry: every web route with its owner area (docs/ui-rebuild/SCREENS.md is generated
 * from it by `npm run screens:md`). Builders edit only their own area file.
 */
import { ADMIN_SCREENS } from './admin';
import { AUTH_SHARED_SCREENS } from './auth-shared';
import { CONFIGURE_SCREENS } from './configure';
import { DEALER_TECH_SCREENS } from './dealer-tech';
import { MONITOR_SCREENS } from './monitor';
import { ORG_SCREENS } from './org';
import type { ScreenArea, ScreenDef } from './types';

export type { ScreenArea, ScreenDef, ScreenStatus } from './types';

export const SCREEN_AREAS: Record<ScreenArea, ScreenDef[]> = {
  'auth-shared': AUTH_SHARED_SCREENS,
  monitor: MONITOR_SCREENS,
  configure: CONFIGURE_SCREENS,
  org: ORG_SCREENS,
  admin: ADMIN_SCREENS,
  'dealer-tech': DEALER_TECH_SCREENS,
};

export interface Screen extends ScreenDef {
  area: ScreenArea;
}

export const SCREENS: Screen[] = (Object.entries(SCREEN_AREAS) as [ScreenArea, ScreenDef[]][]).flatMap(([area, defs]) => defs.map((d) => ({ ...d, area })));

const BY_KEY = new Map(SCREENS.map((s) => [s.key, s]));

export function screenByKey(key: string): Screen | undefined {
  return BY_KEY.get(key);
}

/** Folder of a screen's page relative to apps/web (e.g. `src/app/(app)/alerts/[id]`). */
export function screenFolder(s: Pick<ScreenDef, 'route' | 'shell'>): string {
  return `src/app/(${s.shell})${s.route}`;
}
