/**
 * Screen registry types (UI v2). The registry (src/lib/screens/<area>.ts) is the machine-readable form of
 * docs/ui-rebuild/SCREENS.md: every web route, its owner area, guard permission, contract operations and
 * key edge cases. Placeholder pages, the nav tests and the route-guard tests read it.
 *
 * Area files must only use `import type` so `scripts/gen-screens-md.mjs` can load them with Node's
 * TypeScript type stripping.
 */
import type { PermissionRequirement } from '@/lib/rbac/check';

export type ScreenArea = 'auth-shared' | 'monitor' | 'configure' | 'org' | 'admin' | 'dealer-tech';

/**
 * - `v2`: rebuilt on the v2 design system (sample screens) — refine, do not rewrite;
 * - `v1`: a v1 page exists (thin, pre-v2) — rebuild it in place on the DS, keep its tests' intent;
 * - `placeholder`: a `<ScreenPlaceholder>` page exists — replace its content.
 */
export type ScreenStatus = 'v2' | 'v1' | 'placeholder';

export interface ScreenDef {
  /** Next.js route, e.g. `/alerts/[id]` (folder under src/app/(app) or src/app/(auth)). */
  route: string;
  /** Globally unique screen key; its title is the core message `screens.<key>`. */
  key: string;
  /** English screen name (documentation; the UI uses `screens.<key>`). */
  title: string;
  /** `app` = inside the signed-in shell (src/app/(app)); `auth` = public / pre-session (src/app/(auth)). */
  shell: 'app' | 'auth';
  /** UI permission checked by the page's `requirePermission` (null: any signed-in user, or public for `auth`). */
  perm: PermissionRequirement | null;
  status: ScreenStatus;
  /**
   * Contract operations used, as `METHOD /path` of contracts/openapi.yaml (without /api/v1; public no-login
   * operations keep their root path, e.g. `GET /public/verify/{sha256}`), or a
   * `supabase:` / `client:` / `static:` reference for non-gateway sources. Checked by src/lib/screens/screens.test.ts.
   */
  ops: string[];
  /** Screen-specific edge cases (the universal ones in SCREENS.md §2 apply to every screen as well). */
  edge: string[];
  /** Competitor-study backlog items this screen delivers (docs/research/07-backlog.json ids, e.g. `BL-01`). */
  bl?: string[];
}
