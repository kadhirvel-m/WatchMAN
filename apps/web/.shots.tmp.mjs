// Usage: node shots.mjs [shot-name ...]   (run from apps/web so @playwright/test resolves)
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
const BASE = process.env.BASE ?? 'http://127.0.0.1:3100';
const OUT = process.env.OUT ?? '/home/user/watchman/docs/ui-rebuild/sample';
mkdirSync(OUT, { recursive: true });
const JEW = 'owner@lakshmijewellers.in';
const LOG = 'owner@kaveri-logistics.in';
const A1 = '/alerts/00000000-0000-4000-8008-000000000001';
const only = process.argv.slice(2);

const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' });

async function session({ user, theme = 'dark', locale = 'en', width = 1440, height = 900, mobile = false }) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, locale: 'en-IN', timezoneId: 'Asia/Kolkata', hasTouch: mobile, colorScheme: theme });
  await ctx.addInitScript((t) => { try { localStorage.setItem('theme', t); } catch {} }, theme);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') console.log('  [console.error]', m.text().slice(0, 2500)); });
  page.on('pageerror', (e) => console.log('  [pageerror]', String(e).slice(0, 3500)));
  await page.request.post(`${BASE}/api/mock/reset`);
  await page.goto(`${BASE}/login`);
  await page.getByRole('textbox', { name: 'Email' }).fill(user);
  await page.getByRole('textbox', { name: 'Password' }).fill('WatchMAN@demo1');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(mfa|dashboard)/);
  if (page.url().includes('/mfa')) {
    await page.getByRole('textbox', { name: 'Authentication code' }).fill('123456');
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await page.waitForURL(/\/dashboard/);
  if (locale !== 'en') {
    await ctx.addCookies([{ name: 'NEXT_LOCALE', value: locale, url: BASE }]);
  }
  return { ctx, page };
}
const settle = async (page, ms = 1400) => { await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(ms); };

const SHOTS = {
  'dashboard-dark': async () => { const { ctx, page } = await session({ user: JEW }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.screenshot({ path: `${OUT}/01-dashboard-dark.png`, fullPage: true }); await ctx.close(); },
  'dashboard-light': async () => { const { ctx, page } = await session({ user: JEW, theme: 'light' }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.screenshot({ path: `${OUT}/02-dashboard-light.png`, fullPage: true }); await ctx.close(); },
  'dashboard-tamil': async () => { const { ctx, page } = await session({ user: JEW, locale: 'ta' }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.screenshot({ path: `${OUT}/03-dashboard-tamil-dark.png`, fullPage: true }); await ctx.close(); },
  'dashboard-logistics': async () => { const { ctx, page } = await session({ user: LOG }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.screenshot({ path: `${OUT}/04-dashboard-logistics-dark.png`, fullPage: true }); await ctx.close(); },
  'alert-dark': async () => { const { ctx, page } = await session({ user: JEW }); await page.goto(`${BASE}${A1}`); await settle(page); await page.getByTestId('player-toggle').click(); await page.waitForTimeout(9000); await page.getByTestId('player-toggle').click(); await page.mouse.move(700, 20); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/05-alert-detail-dark.png`, fullPage: true }); await ctx.close(); },
  'alert-light': async () => { const { ctx, page } = await session({ user: JEW, theme: 'light' }); await page.goto(`${BASE}${A1}`); await settle(page); await page.getByTestId('player-toggle').click(); await page.waitForTimeout(9000); await page.getByTestId('player-toggle').click(); await page.mouse.move(700, 20); await page.waitForTimeout(400); await page.screenshot({ path: `${OUT}/06-alert-detail-light.png`, fullPage: true }); await ctx.close(); },
  'live-9': async () => { const { ctx, page } = await session({ user: JEW }); await page.goto(`${BASE}/live?layout=9`); await settle(page); await page.screenshot({ path: `${OUT}/07-live-wall-9up-dark.png`, fullPage: true }); await ctx.close(); },
  'live-16': async () => { const { ctx, page } = await session({ user: JEW, width: 1920, height: 1080 }); await page.goto(`${BASE}/live?layout=16&fs=1`); await settle(page); await page.screenshot({ path: `${OUT}/08-live-wall-16up-fullscreen.png` }); await ctx.close(); },
  'palette': async () => { const { ctx, page } = await session({ user: JEW }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.keyboard.press('Control+k'); await page.waitForTimeout(500); await page.keyboard.type('tray'); await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/09-command-palette.png` }); await ctx.close(); },
  'notifications': async () => { const { ctx, page } = await session({ user: JEW }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.getByTestId('notifications-bell').click(); await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/10-notifications-popover.png` }); await ctx.close(); },
  'styleguide-dark': async () => { const { ctx, page } = await session({ user: JEW }); await page.goto(`${BASE}/styleguide`); await settle(page, 2000); await page.screenshot({ path: `${OUT}/11-styleguide-dark.png`, fullPage: true }); await ctx.close(); },
  'styleguide-light': async () => { const { ctx, page } = await session({ user: JEW, theme: 'light' }); await page.goto(`${BASE}/styleguide`); await settle(page, 2000); await page.screenshot({ path: `${OUT}/12-styleguide-light.png`, fullPage: true }); await ctx.close(); },
  'mobile-dashboard': async () => { const { ctx, page } = await session({ user: JEW, width: 390, height: 844, mobile: true }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.screenshot({ path: `${OUT}/13-mobile-dashboard.png`, fullPage: true }); await ctx.close(); },
  'mobile-alert': async () => { const { ctx, page } = await session({ user: JEW, width: 390, height: 844, mobile: true }); await page.goto(`${BASE}${A1}`); await settle(page); await page.screenshot({ path: `${OUT}/14-mobile-alert-detail.png`, fullPage: true }); await ctx.close(); },
  'mobile-nav': async () => { const { ctx, page } = await session({ user: JEW, width: 390, height: 844, mobile: true }); await page.goto(`${BASE}/dashboard`); await settle(page); await page.getByRole('button', { name: 'Open menu' }).click(); await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/15-mobile-nav-drawer.png` }); await ctx.close(); },
};
for (const [name, fn] of Object.entries(SHOTS)) {
  if (only.length && !only.includes(name)) continue;
  const t0 = Date.now();
  try { await fn(); console.log('ok', name, `${Date.now() - t0}ms`); } catch (e) { console.log('FAIL', name, String(e).slice(0, 400)); }
}
await browser.close();
