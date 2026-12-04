import { test, type Browser } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { OTP, PASSWORD, USERS } from './helpers';

const BASE = 'http://127.0.0.1:3104';
const OUT = join(process.cwd(), '..', '..', 'docs', 'ui-rebuild', 'screens', 'org');
const ONLY = process.env.SHOTS_ONLY ? new Set(process.env.SHOTS_ONLY.split(',')) : null;

// [nn, route, slug, top6]
const ROUTES: [string, string, string, boolean][] = [
  ['01', '/users', 'users', true],
  ['02', '/users/invite', 'users-invite', false],
  ['03', '/users/00000000-0000-4000-8009-000000000005', 'users-id', false],
  ['04', '/roles', 'roles', false],
  ['05', '/roles/new', 'roles-new', false],
  ['06', '/roles/00000000-0000-4000-8403-000000000002', 'roles-id-matrix', true],
  ['07', '/staff', 'staff', false],
  ['08', '/staff/new', 'staff-new', false],
  ['09', '/staff/00000000-0000-4000-8404-000000000001', 'staff-id', false],
  ['10', '/staff/00000000-0000-4000-8404-000000000002/consent', 'staff-id-consent', true],
  ['11', '/staff/00000000-0000-4000-8404-000000000001/face', 'staff-id-face', false],
  ['12', '/billing', 'billing', true],
  ['13', '/billing/invoices', 'billing-invoices', false],
  ['14', '/billing/invoices/00000000-0000-4000-8406-000000000001', 'billing-invoices-id', false],
  ['15', '/billing/payments', 'billing-payments', false],
  ['16', '/billing/plan', 'billing-plan', false],
  ['17', '/billing/retention', 'billing-retention', false],
  ['18', '/privacy', 'privacy', false],
  ['19', '/privacy/new', 'privacy-new', false],
  ['20', '/privacy/00000000-0000-4000-8409-000000000005', 'privacy-id', true],
  ['21', '/privacy/signage', 'privacy-signage', false],
  ['22', '/privacy/register', 'privacy-register', false],
  ['23', '/legal-holds', 'legal-holds', false],
  ['24', '/legal-holds/00000000-0000-4000-8410-000000000001', 'legal-holds-id', false],
  ['25', '/audit', 'audit', true],
  ['26', '/audit/00000000-0000-4000-8413-000000000003', 'audit-id', false],
  ['27', '/support', 'support', false],
  ['28', '/support/new', 'support-new', false],
  ['29', '/support/00000000-0000-4000-8411-000000000001', 'support-id', false],
  ['30', '/sso', 'sso', false],
];

async function session(browser: Browser, opts: { theme: 'dark' | 'light'; locale: 'en' | 'ta'; width: number; height: number }) {
  const ctx = await browser.newContext({ viewport: { width: opts.width, height: opts.height }, deviceScaleFactor: 2, locale: 'en-IN', timezoneId: 'Asia/Kolkata', baseURL: BASE });
  await ctx.addCookies([{ name: 'NEXT_LOCALE', value: opts.locale, url: BASE }]);
  await ctx.addInitScript((t) => window.localStorage.setItem('theme', t), opts.theme);
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.locator('input[type="email"], input[name="email"]').first().fill(USERS.owner);
  await page.locator('input[type="password"]').first().fill(PASSWORD);
  await page.locator('button[type="submit"]').first().click();
  await page.waitForURL(/\/(mfa|dashboard)/);
  if (page.url().includes('/mfa')) {
    await page.locator('input').first().fill(OTP);
    await page.keyboard.press('Enter');
    await page.waitForURL(/\/dashboard/);
  }
  return { ctx, page };
}

const VARIANTS = [
  { name: 'dark', theme: 'dark', locale: 'en', width: 1440, height: 900, all: true },
  { name: 'light', theme: 'light', locale: 'en', width: 1440, height: 900, all: false },
  { name: 'tamil-dark', theme: 'dark', locale: 'ta', width: 1440, height: 900, all: false },
  { name: 'mobile-dark', theme: 'dark', locale: 'en', width: 390, height: 844, all: false },
] as const;

for (const v of VARIANTS) {
  test(`shots ${v.name}`, async ({ browser, request }) => {
    test.setTimeout(600_000);
    mkdirSync(OUT, { recursive: true });
    await request.post(`${BASE}/api/mock/reset`);
    const { ctx, page } = await session(browser, v);
    for (const [nn, route, slug, top] of ROUTES) {
      if (!v.all && !top) continue;
      if (ONLY && !ONLY.has(nn)) continue;
      await page.goto(route);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(OUT, `${nn}-${slug}-${v.name}.png`), fullPage: v.name === 'mobile-dark' });
    }
    await ctx.close();
  });
}
