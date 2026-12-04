#!/usr/bin/env node
/* eslint-disable no-console -- CLI progress output */
/**
 * Screenshots every screen in the UI v2 registry (src/lib/screens/<area>.ts) against a MOCK-mode server.
 *
 *   npm run build:mock && PORT=3120 node scripts/start-standalone.mjs &
 *   node scripts/shoot-screens.mjs --base http://127.0.0.1:3120 --out ../../docs/screenshots/v2/web [--only alerts] [--variants]
 *
 * - Desktop 1440x900 @2x, dark, English; the viewport grows to the page height, capped below 8000 px (3999 CSS px).
 * - Output: <out>/<area>/NN-<slug>.png (NN = order in the area registry) and <out>/index.json (route, final URL,
 *   overflow, console errors) — docs/screenshots/v2/README.md is written from it.
 * - Dynamic segments ([id], [token] …) are resolved from the first matching link on the parent list page, or from
 *   the demo fixtures below for public links.
 * - --variants also shoots light, Tamil and 390 px versions of the KEY screens, and the logistics tenant's main
 *   screens, into <out>/variants/ (--variants-only [--variant light|ta|390|logistics] skips the main run).
 * Demo logins: owner@lakshmijewellers.in, admin@watchman.in, dealer@securetech.in, tech@watchman.in — password
 * WatchMAN@demo1, TOTP 123456 (mock mode only).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};
const BASE = opt('base', 'http://127.0.0.1:3120');
const OUT = resolve(opt('out', join(web, '..', '..', 'docs', 'screenshots', 'v2', 'web')));
const ONLY = opt('only', '');
const VARIANTS = args.includes('--variants');
const VARIANTS_ONLY = args.includes('--variants-only');
const ONLY_VARIANT = opt('variant', ''); // with --variants-only: light | ta | 390 | logistics
const EXEC = process.env.PW_CHROMIUM_PATH ?? '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome';
const MAX_CSS_H = 3999; // 2x → < 8000 px

const PASSWORD = 'WatchMAN@demo1';
const USERS = { owner: 'owner@lakshmijewellers.in', kaveri: 'owner@kaveri-logistics.in', admin: 'admin@watchman.in', dealer: 'dealer@securetech.in', tech: 'tech@watchman.in' };
const VERIFY_HASH = '1065831716416b7f6151ea02df4baa23eb7d49f340535bb25346b9a4531baac6';

/** Concrete URLs for public / token routes (mock fixtures). */
const FIXED = {
  '/invite/[token]': '/invite/lj-manager-7Q2K',
  '/share/[token]': '/share/demo-live',
  '/proof/[token]': '/proof/demo-proof',
  '/privacy-request/[code]': '/privacy-request/LJ-TNR-01',
  '/help/[slug]': '/help/whatsapp-alerts',
  '/verify': `/verify?h=${VERIFY_HASH}`,
  '/reset-password': '/reset-password?token=demo-reset',
  // The connectors list opens rows with router.push (no links), so use the first demo connector (mockId(16, 1)).
  '/integrations/[id]': '/integrations/00000000-0000-4000-8016-000000000001',
  '/integrations/[id]/runs': '/integrations/00000000-0000-4000-8016-000000000001/runs',
};
/** Where to find ids for a prefix that has no list page of its own. */
// `src` is the page to read links from, `base` the path prefix the ids follow there.
const ID_SOURCE = {
  '/live': { src: '/cameras', base: '/cameras' },
  '/tech/jobs': { src: '/tech' },
  '/tech/surveys': { src: '/tech', base: '/tech/jobs' }, // a survey is opened by its job id
  '/alerts/threads': { src: '/alerts?view=threads' },
};
/** Logistics-only screens are shown with the logistics demo tenant (the jewellery tenant has no trucks). */
const LOGISTICS = ['/vehicles', '/shipments', '/weighbridge'];

/** Screens shown in light, Tamil and 390 px as well. */
const KEY_SCREENS = ['/login', '/dashboard', '/alerts', '/alerts/[id]', '/live', '/live/[cameraId]', '/cameras', '/sites/[id]', '/rules', '/reports', '/staff/[id]/face', '/billing', '/admin', '/dealer', '/tech', '/share/[token]'];

function userFor(s) {
  if (s.shell === 'auth') {
    if (['/mfa', '/mfa/setup'].includes(s.route)) return 'admin-mfa';
    if (['/welcome', '/inbox', '/account', '/account/security', '/account/notifications', '/help', '/help/[slug]', '/changelog', '/status'].includes(s.route)) return 'owner';
    return null;
  }
  if (s.route.startsWith('/admin')) return 'admin';
  if (s.route.startsWith('/dealer')) return 'dealer';
  if (s.route.startsWith('/tech')) return 'tech';
  if (LOGISTICS.some((p) => s.route === p || s.route.startsWith(`${p}/`))) return 'kaveri';
  return 'owner';
}

const slugOf = (route) =>
  route
    .replace(/^\//, '')
    .replace(/\[(\w+)\]/g, (_, p) => (p === 'id' || p.endsWith('Id') ? 'id' : p))
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/-+$/, '')
    .toLowerCase() || 'root';

async function loadRegistry() {
  const areas = { 'auth-shared': 'auth-shared.ts', monitor: 'monitor.ts', configure: 'configure.ts', org: 'org.ts', admin: 'admin.ts', 'dealer-tech': 'dealer-tech.ts' };
  const out = [];
  for (const [area, file] of Object.entries(areas)) {
    const mod = await import(pathToFileURL(join(web, 'src', 'lib', 'screens', file)).href);
    const defs = Object.values(mod).find(Array.isArray);
    defs.forEach((d, i) => out.push({ ...d, area, n: String(i + 1).padStart(2, '0') }));
  }
  return out;
}

const browser = await chromium.launch({ executablePath: EXEC });

async function newSession({ who, theme = 'dark', locale = 'en', width = 1440, height = 900 }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, timezoneId: 'Asia/Kolkata', locale: 'en-IN', colorScheme: theme, hasTouch: width < 600 });
  await ctx.addInitScript((t) => {
    try {
      localStorage.setItem('theme', t);
    } catch {}
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)));
  await page.request.post(`${BASE}/api/mock/reset`);
  if (who) {
    const email = USERS[who === 'admin-mfa' ? 'admin' : who];
    await page.goto(`${BASE}/login`);
    await page.getByRole('textbox', { name: 'Email' }).fill(email);
    await page.getByRole('textbox', { name: 'Password', exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(/\/(mfa|dashboard|admin|dealer|tech|welcome)/, { timeout: 90_000 });
    if (who !== 'admin-mfa' && page.url().includes('/mfa')) {
      await page.getByRole('textbox', { name: 'Authentication code' }).fill('123456');
      await page.getByRole('button', { name: 'Verify', exact: true }).click();
      await page.waitForURL(/\/(dashboard|admin|dealer|tech|welcome)/, { timeout: 90_000 });
    }
  }
  if (locale !== 'en') await ctx.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: BASE }]);
  return { ctx, page, errors };
}

const settle = async (page, ms = 1200) => {
  await page.waitForLoadState('networkidle', { timeout: 6_000 }).catch(() => {});
  await page.waitForTimeout(ms);
};

const idCache = new Map();
/** Resolves `[param]` segments left to right from links on the parent page. */
async function resolveRoute(page, route, staticChildren) {
  if (FIXED[route]) return FIXED[route];
  const segs = route.split('/').slice(1);
  let path = '';
  let pattern = '';
  for (const seg of segs) {
    if (!seg.startsWith('[')) {
      path += `/${seg}`;
      pattern += `/${seg}`;
      continue;
    }
    const key = `${pattern}/${seg}`;
    let id = idCache.get(key);
    if (!id) {
      const srcDef = ID_SOURCE[pattern] ?? {};
      const src = srcDef.src ?? path;
      await page.goto(`${BASE}${src}`, { waitUntil: 'load', timeout: 60_000 }).catch(() => {});
      await settle(page, 600);
      const base = srcDef.base ?? path;
      const skip = new Set([...(staticChildren.get(pattern) ?? []), ...(staticChildren.get(base) ?? [])]);
      const fromLinks = await page.evaluate(
        ({ base, skip }) => {
          const found = [];
          for (const a of document.querySelectorAll('a[href]')) {
            const u = new URL(a.getAttribute('href'), location.href);
            if (u.origin !== location.origin || !u.pathname.startsWith(`${base}/`)) continue;
            const next = decodeURIComponent(u.pathname.slice(base.length + 1).split('/')[0] ?? '');
            if (next && !skip.includes(next)) found.push(next);
          }
          // Prefer ids (they contain digits) over sub-pages like /users/invite; slugs such as /reports/jewellery otherwise.
          return { id: found.find((x) => /\d/.test(x)) ?? null, any: found[0] ?? null };
        },
        { base, skip: [...skip] },
      );
      id = fromLinks.id;
      // Rows that navigate on click (router.push) instead of links: open the first one and read the URL.
      if (!id) id = await idFromRowClick(page, base, [...skip]);
      if (!id) id = fromLinks.any;
      if (!id) return null;
      idCache.set(key, id);
    }
    path += `/${encodeURIComponent(id)}`;
    pattern += `/${seg}`;
  }
  return path;
}

async function idFromRowClick(page, base, skip) {
  const rows = page.locator('main tbody tr:visible, main [role="row"][tabindex]:visible, main [data-row]:visible');
  const n = Math.min(await rows.count(), 6);
  for (let i = 0; i < n; i++) {
    const before = page.url();
    await rows.nth(i).click({ timeout: 3_000 }).catch(() => {});
    await page.waitForTimeout(1_200);
    const u = new URL(page.url());
    if (page.url() !== before && u.pathname.startsWith(`${base}/`)) {
      const next = decodeURIComponent(u.pathname.slice(base.length + 1).split('/')[0] ?? '');
      if (next && !skip.includes(next)) return next;
    }
    if (page.url() !== before) await page.goBack().catch(() => {});
  }
  return null;
}

async function shoot(page, url, file) {
  await page.goto(`${BASE}${url}`, { waitUntil: 'load', timeout: 90_000 }).catch(() => {});
  await settle(page);
  await page.mouse.move(1, 1).catch(() => {});
  const { h, overflow } = await page.evaluate(() => ({ h: document.documentElement.scrollHeight, overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }));
  const vp = page.viewportSize();
  mkdirSync(dirname(file), { recursive: true });
  // Grow the viewport to the page height (capped) instead of a stitched full-page capture, so sticky sidebars
  // and h-screen layouts fill the whole image.
  const tall = Math.min(Math.max(h, vp.height), MAX_CSS_H);
  if (tall > vp.height) {
    await page.setViewportSize({ width: vp.width, height: tall });
    await page.waitForTimeout(500);
  }
  await page.screenshot({ path: file });
  if (tall > vp.height) await page.setViewportSize(vp);
  return { final: new URL(page.url()).pathname + new URL(page.url()).search, overflow, height: Math.min(h, MAX_CSS_H) * 2 };
}

const screens = await loadRegistry();
// Static siblings of dynamic segments (e.g. /alerts/threads next to /alerts/[id]) must not be taken as ids.
const staticChildren = new Map();
for (const s of screens) {
  const segs = s.route.split('/');
  const last = segs.at(-1);
  const parent = segs.slice(0, -1).join('/');
  if (!last.startsWith('[')) (staticChildren.get(parent) ?? staticChildren.set(parent, new Set()).get(parent)).add(last);
}

const index = [];
const failures = [];
if (!VARIANTS_ONLY) {
  const groups = new Map();
  for (const s of screens) {
    if (ONLY && !s.route.includes(ONLY) && s.area !== ONLY) continue;
    const who = userFor(s);
    // Public pages each get a clean, signed-out context; signed-in screens share one session per user.
    const g = who ? who : `public:${s.route}`;
    (groups.get(g) ?? groups.set(g, []).get(g)).push(s);
  }
  for (const [g, list] of groups) {
    const who = g.startsWith('public:') ? null : g;
    const { ctx, page, errors } = await newSession({ who });
    for (const s of list) {
      const file = join(OUT, s.area, `${s.n}-${slugOf(s.route)}.png`);
      errors.length = 0;
      try {
        const url = s.route === '/mfa' && who === 'admin-mfa' ? null : await resolveRoute(page, s.route, staticChildren);
        if (url === null && s.route !== '/mfa') throw new Error('could not resolve route parameters');
        const r = url === null ? await shoot(page, new URL(page.url()).pathname, file) : await shoot(page, url, file);
        const entry = { area: s.area, n: s.n, key: s.key, title: s.title, route: s.route, url: url ?? '/mfa', file: file.slice(OUT.length + 1), ...r, errors: errors.length };
        index.push(entry);
        const redirected = url && r.final.split('?')[0] !== url.split('?')[0];
        console.log(`${entry.file}  ${url ?? '/mfa'}${redirected ? `  -> ${r.final}` : ''}${r.overflow > 0 ? `  OVERFLOW ${r.overflow}px` : ''}${errors.length ? `  errors=${errors.length}: ${errors[0]}` : ''}`);
      } catch (e) {
        failures.push({ route: s.route, error: String(e.message ?? e).split('\n')[0] });
        console.log(`FAIL ${s.area} ${s.route}: ${String(e.message ?? e).split('\n')[0]}`);
      }
    }
    await ctx.close();
  }
  mkdirSync(OUT, { recursive: true });
  // A partial (--only) run merges its shots into the existing index.
  let shots = index;
  let allFailures = failures;
  const indexFile = join(OUT, 'index.json');
  if (ONLY && existsSync(indexFile)) {
    const prev = JSON.parse(readFileSync(indexFile, 'utf8'));
    const done = new Set([...index.map((x) => x.route), ...failures.map((f) => f.route)]);
    shots = [...prev.shots.filter((x) => !done.has(x.route)), ...index].sort((a, b) => a.area.localeCompare(b.area) || a.n.localeCompare(b.n));
    allFailures = [...prev.failures.filter((f) => !done.has(f.route)), ...failures];
  }
  writeFileSync(indexFile, `${JSON.stringify({ base: 'mock', viewport: '1440x900@2x', theme: 'dark', locale: 'en', shots, failures: allFailures }, null, 1)}\n`);
}

if (VARIANTS || VARIANTS_ONLY) {
  const pick = (routes) => routes.map((r) => screens.find((s) => s.route === r)).filter(Boolean);
  const variants = [
    { name: 'light', theme: 'light', list: pick(KEY_SCREENS) },
    { name: 'ta', locale: 'ta', list: pick(KEY_SCREENS) },
    { name: '390', width: 390, height: 844, list: pick(KEY_SCREENS) },
    // The second demo tenant (Kaveri Logistics): its dashboard, alerts and reports differ by vertical.
    { name: 'logistics', user: 'kaveri', list: pick(['/dashboard', '/alerts', '/live', '/reports', '/cameras', '/sites']) },
  ].filter((v) => !ONLY_VARIANT || v.name === ONLY_VARIANT);
  for (const v of variants) {
    const byUser = new Map();
    for (const s of v.list) {
      const who = v.user && userFor(s) === 'owner' ? v.user : userFor(s);
      const g = who ?? `public:${s.route}`;
      (byUser.get(g) ?? byUser.set(g, []).get(g)).push(s);
    }
    for (const [g, list] of byUser) {
      const who = g.startsWith('public:') ? null : g;
      const { ctx, page } = await newSession({ who, theme: v.theme, locale: v.locale, width: v.width, height: v.height });
      for (const s of list) {
        const file = join(OUT, 'variants', `${s.area}-${s.n}-${slugOf(s.route)}-${v.name}.png`);
        try {
          const url = await resolveRoute(page, s.route, staticChildren);
          if (!url) throw new Error('could not resolve route parameters');
          const r = await shoot(page, url, file);
          console.log(`variants/${file.split('/').pop()}${r.overflow > 0 ? `  OVERFLOW ${r.overflow}px` : ''}`);
        } catch (e) {
          failures.push({ route: `${s.route} (${v.name})`, error: String(e.message ?? e).split('\n')[0] });
          console.log(`FAIL variant ${v.name} ${s.route}: ${String(e.message ?? e).split('\n')[0]}`);
        }
      }
      await ctx.close();
    }
  }
}

await browser.close();
console.log(`done: ${index.length} screens, ${failures.length} failures`);
if (failures.length) process.exitCode = 1;
