/**
 * The screen registry (docs/ui-rebuild/SCREENS.md) and the app stay in lock-step:
 * every registry route has a page and every page is registered; contract operations exist; pages guard with
 * the registry permission; nav targets are registered screens; backlog ids are real.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';
import { ACCOUNT_NAV, NAV } from '@/lib/nav';
import { ALL_PERMISSIONS } from '@/lib/rbac/permissions';
import { isPublicPath } from '@/proxy';
import { hasOperation } from '@/test/contract';
import { SCREENS, screenFolder } from '.';
import { APP_ROUTE_KEYS } from './route-keys';

const ROOT = process.cwd();
const APP = join(ROOT, 'src', 'app');
const UNREGISTERED_PAGES = new Set(['/', '/styleguide', '/forbidden', '/offline']);
const NON_GATEWAY = /^(supabase|client|static):/;

function pages(dir: string, prefix = ''): { route: string; file: string }[] {
  const out: { route: string; file: string }[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name === 'api' || name.startsWith('_')) continue;
      out.push(...pages(p, /^\(.*\)$/.test(name) ? prefix : `${prefix}/${name}`));
    } else if (name === 'page.tsx') out.push({ route: prefix || '/', file: p });
  }
  return out;
}

describe('screen registry', () => {
  it('has unique keys and routes and a sensible size', () => {
    const keys = SCREENS.map((s) => s.key);
    const routes = SCREENS.map((s) => s.route);
    expect(new Set(keys).size).toBe(keys.length);
    expect(new Set(routes).size).toBe(routes.length);
    expect(SCREENS.length).toBeGreaterThanOrEqual(150);
  });

  it('every registry route has a page in its shell, and every page is registered', () => {
    const missing = SCREENS.filter((s) => !existsSync(join(ROOT, screenFolder(s), 'page.tsx'))).map((s) => screenFolder(s));
    expect(missing).toEqual([]);
    const registered = new Set(SCREENS.map((s) => s.route));
    const extra = pages(APP).filter((p) => !registered.has(p.route) && !UNREGISTERED_PAGES.has(p.route)).map((p) => p.route);
    expect(extra).toEqual([]);
  });

  it('placeholder pages render <ScreenPlaceholder> with their own area and key; v1/v2 pages guard with the registry permission', () => {
    const wrong: string[] = [];
    for (const s of SCREENS) {
      const src = readFileSync(join(ROOT, screenFolder(s), 'page.tsx'), 'utf8');
      if (s.status === 'placeholder') {
        if (src.includes('ScreenPlaceholder') && !src.includes(`area="${s.area}" screen="${s.key}"`)) wrong.push(`${s.route}: placeholder must be area="${s.area}" screen="${s.key}"`);
      } else if (s.shell === 'app' && typeof s.perm === 'string' && !src.includes(`requirePermission('${s.perm}')`)) {
        wrong.push(`${s.route}: expected requirePermission('${s.perm}')`);
      }
      if (s.status !== 'placeholder' && src.includes('ScreenPlaceholder')) wrong.push(`${s.route}: status ${s.status} but still a placeholder`);
    }
    expect(wrong).toEqual([]);
  });

  it('every operation exists in contracts/openapi.yaml (or names a non-gateway source)', () => {
    const spec = yaml.load(readFileSync(join(ROOT, '..', '..', 'contracts', 'openapi.yaml'), 'utf8')) as { paths: Record<string, Record<string, unknown>> };
    /** Public no-login operations are mounted at the root (e.g. /public/verify/{sha256}), not under /api/v1. */
    const rootOp = (method: string, path: string) => !path.startsWith('/api/') && Boolean(spec.paths[path]?.[method.toLowerCase()]);
    const bad = SCREENS.flatMap((s) =>
      s.ops.filter((op) => {
        if (NON_GATEWAY.test(op)) return false;
        const [method, path] = op.split(' ');
        return !method || !path || !(hasOperation(method, path) || rootOp(method, path));
      }).map((op) => `${s.route}: ${op}`),
    );
    expect(bad).toEqual([]);
  });

  it('permissions are catalogued UI permissions', () => {
    const reqs = SCREENS.flatMap((s) => (s.perm === null ? [] : typeof s.perm === 'string' ? [s.perm] : 'anyOf' in s.perm ? s.perm.anyOf : s.perm.allOf));
    expect(reqs.filter((p) => !(ALL_PERMISSIONS as readonly string[]).includes(p))).toEqual([]);
  });

  it('the generated route-key map (breadcrumbs) matches the registry (run npm run screens:md)', () => {
    const expected = SCREENS.filter((s) => s.shell === 'app').map((s) => [s.route, s.key]).sort((a, b) => a[0]!.localeCompare(b[0]!));
    expect(APP_ROUTE_KEYS.map(([r, k]) => [r, k])).toEqual(expected);
  });

  it('nav and account targets are registered screens with the same permission', () => {
    const byRoute = new Map(SCREENS.map((s) => [s.route, s]));
    const bad: string[] = [];
    for (const i of [...NAV.flatMap((g) => g.items), ...ACCOUNT_NAV]) {
      const s = byRoute.get(i.href);
      if (!s) bad.push(`${i.href}: not in the registry`);
      else if (JSON.stringify(s.perm) !== JSON.stringify(i.perm)) bad.push(`${i.href}: nav perm ${JSON.stringify(i.perm)} ≠ screen perm ${JSON.stringify(s.perm)}`);
    }
    expect(bad).toEqual([]);
  });

  it('public auth-shell screens are reachable without a session; app screens are not', () => {
    const PRIVATE_AUTH = new Set(['/mfa', '/mfa/setup']);
    const sample = (route: string) => route.replace(/\[[^\]]+\]/g, 'x');
    const wrong = SCREENS.filter((s) => (s.shell === 'auth' && !PRIVATE_AUTH.has(s.route)) !== isPublicPath(sample(s.route))).map((s) => s.route);
    expect(wrong).toEqual([]);
  });

  it('backlog tags reference docs/research/07-backlog.json and every backlog item is mapped', () => {
    const backlog = JSON.parse(readFileSync(join(ROOT, '..', '..', 'docs', 'research', '07-backlog.json'), 'utf8')) as { id: string }[];
    const ids = new Set(backlog.map((b) => b.id));
    const tags = new Set(SCREENS.flatMap((s) => s.bl ?? []));
    expect([...tags].filter((t) => !ids.has(t))).toEqual([]);
    expect([...ids].filter((id) => !tags.has(id))).toEqual([]);
  });
});
