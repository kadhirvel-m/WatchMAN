// Local screenshot helper for the admin rebuild (not a test; removed before commit).
// usage: node e2e/.shots.mjs <outDir> <variant> <path>[=name] ...   variant: dark | light | ta | mobile
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';

const [outDir, variant, ...paths] = process.argv.slice(2);
const BASE = process.env.BASE ?? 'http://localhost:3105';
const USER = process.env.USER_EMAIL ?? 'admin@watchman.in';
mkdirSync(outDir, { recursive: true });
const browser = await chromium.launch();
const mobile = variant === 'mobile';
const ctx = await browser.newContext({
  viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
  deviceScaleFactor: mobile ? 2 : 2,
});
await ctx.addInitScript((t) => window.localStorage.setItem('theme', t), variant === 'light' ? 'light' : 'dark');
if (variant === 'ta') await ctx.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: BASE }]);
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text().slice(0, 300));
});
await page.goto(`${BASE}/login`);
await page.getByRole('textbox', { name: /Email|மின்னஞ்சல்/ }).fill(USER);
await page.locator('input[type=password]').fill('WatchMAN@demo1');
await page.locator('button[type=submit]').click();
await page.waitForURL(/\/(mfa|dashboard|admin|dealer|tech)/);
if (page.url().includes('/mfa')) {
  await page.locator('input').first().fill('123456');
  await page.locator('button[type=submit]').first().click();
}
await page.waitForURL(/\/(dashboard|admin|dealer|tech)/);
for (const spec of paths) {
  const [p, name] = spec.split('=');
  errors.length = 0;
  await page.goto(`${BASE}${p}`);
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForFunction(() => document.querySelectorAll('.animate-shimmer').length === 0, null, { timeout: 20000 }).catch(() => console.log('  (still loading)'));
  await page.waitForTimeout(700);
  const file = `${outDir}/${name ?? p.replace(/\W+/g, '-')}-${variant}.png`;
  await page.screenshot({ path: file, fullPage: true });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  console.log(file, overflow > 0 ? `OVERFLOW ${overflow}px` : '', errors.length ? `ERRORS: ${errors.join(' | ')}` : '');
}
await browser.close();
