/**
 * Static registry of the UI v2 area mock routes. Builders never edit this file: each area owns
 * ./<area>.ts (routes) and ./<area>.fixtures.ts (seed data). `platform` holds the mocks of the
 * contract additions shared by several areas (live video, playback, rule tests, analytics, …) and ./platform-backlog.ts the competitor-backlog
 * (BL-xx) additions. ./shared.ts holds the single definition of routes several areas use.
 */
import type { RouteDef } from '../kit';
import { handlers as platform } from './platform';
import { handlers as platformBacklog } from './platform-backlog';
import { handlers as authShared } from './auth-shared';
import { handlers as monitor } from './monitor';
import { handlers as configure } from './configure';
import { handlers as org } from './org';
import { handlers as admin } from './admin';
import { handlers as dealerTech } from './dealer-tech';
import { handlers as shared } from './shared';

export const MOCK_AREAS = ['platform', 'shared', 'auth-shared', 'monitor', 'configure', 'org', 'admin', 'dealer-tech'] as const;
export type MockArea = (typeof MOCK_AREAS)[number];

const tag = (area: MockArea, defs: RouteDef[]): RouteDef[] => defs.map((d) => ({ ...d, area }));

export const AREA_ROUTES: RouteDef[] = [
  ...tag('platform', platform),
  ...tag('platform', platformBacklog),
  // Routes several areas use, with one definition each (./shared.ts).
  ...tag('shared', shared),
  ...tag('auth-shared', authShared),
  ...tag('monitor', monitor),
  ...tag('configure', configure),
  ...tag('org', org),
  ...tag('admin', admin),
  ...tag('dealer-tech', dealerTech),
];
