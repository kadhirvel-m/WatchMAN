import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { login, resetMock, USERS } from './helpers';

const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const DEMO_TEXT = 'Lakshmi Jewellers T. Nagar - evidence demo clip';
const DEMO_HASH = '1065831716416b7f6151ea02df4baa23eb7d49f340535bb25346b9a4531baac6';
const base = () => String(test.info().project.use.baseURL ?? 'http://127.0.0.1:3100');

async function useTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
}
async function useTamil(page: Page) {
  await page.context().addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: base() }]);
}
async function noHorizontalScroll(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, label).toBeLessThanOrEqual(0);
}
async function axe(page: Page) {
  await page.waitForLoadState('networkidle');
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    // @ts-expect-error -- injected global
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations
      .filter((v: { impact: string }) => v.impact === 'serious' || v.impact === 'critical')
      .map((v: { id: string; nodes: { target: string[] }[] }) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  });
}

test.describe('auth-shared: public pages (no login)', () => {
  test('verify: ?h= deep link shows the certificate; a dropped file is hashed in the browser and matched', async ({ page }) => {
    await page.goto(`/verify?h=${DEMO_HASH}`);
    await expect(page.getByTestId('verify-match')).toBeVisible();
    await expect(page.getByTestId('verify-match')).toContainText('La******');
    await page.getByTestId('verify-again').click();
    await page.getByTestId('verify-file').setInputFiles({ name: 'TNagar_Counter2.mp4', mimeType: 'video/mp4', buffer: Buffer.from(DEMO_TEXT) });
    await expect(page.getByTestId('verify-match')).toBeVisible();
    await expect(page.getByTestId('verify-sha')).toHaveText(DEMO_HASH);
    await page.getByTestId('verify-again').click();
    await page.getByTestId('verify-hash').fill('b'.repeat(64));
    await page.getByTestId('verify-hash-submit').click();
    await expect(page.getByTestId('verify-nomatch')).toBeVisible();
  });

  test('share: live tiles with countdown and viewing notice; expired and unknown links explained', async ({ page }) => {
    await page.goto('/share/demo-live');
    await expect(page.getByTestId('share-countdown')).toContainText(/\d+:\d\d/);
    await expect(page.getByTestId('share').getByRole('listitem')).toHaveCount(2);
    await expect(page.getByTestId('share-notice')).toBeVisible();
    await page.goto('/share/demo-expired');
    await expect(page.getByTestId('share-expired')).toBeVisible();
    await page.goto('/share/not-a-real-link');
    await expect(page.getByTestId('share-not_found')).toBeVisible();
  });

  test('proof: only this shipment, stills and expiry', async ({ page }) => {
    await page.goto('/proof/demo-proof');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('KL/CBE/26-27/04571');
    await expect(page.getByTestId('proof-stills').locator('li')).toHaveCount(4);
    await page.goto('/proof/demo-proof-expired');
    await expect(page.getByTestId('proof-expired')).toBeVisible();
  });

  test('privacy request: Tamil first, English toggle, submit gives a reference', async ({ page }) => {
    await page.goto('/privacy-request/LJ-TNR-01');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('தனியுரிமைக் கோரிக்கை');
    await page.getByTestId('privacy-lang').click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Privacy request');
    await page.getByLabel('Your name').fill('Revathi Subramaniam');
    await page.getByLabel('Mobile number').fill('98400 55667');
    await page.getByLabel('Details').fill('Visited on 28 Nov around 6 pm, blue saree, near Counter 2.');
    await page.getByRole('checkbox').click();
    await page.getByTestId('privacy-submit').click();
    await expect(page.getByTestId('privacy-reference')).toContainText(/DR-[0-9A-F]{8}/);
    await page.goto('/privacy-request/LJ-OLD-09');
    await expect(page.getByTestId('privacy-revoked')).toBeVisible();
  });
});

test.describe('auth-shared: signed-in screens', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  test('inbox: mark all read optimistically; a link the manager can no longer open shows a permission state', async ({ page }) => {
    await login(page, USERS.manager);
    await page.goto('/inbox');
    const items = page.getByTestId('inbox-item');
    await expect(items.first()).toBeVisible();
    await items.filter({ hasText: 'Your access was updated' }).getByRole('button', { name: 'Your access was updated', exact: true }).click();
    await expect(page.getByTestId('link-denied')).toBeVisible();
    await page.getByTestId('mark-all-read').click();
    await expect(page.locator('[data-testid="inbox-item"][data-unread="true"]')).toHaveCount(0);
  });

  test('account: profile, sessions & devices, notification preferences', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/account');
    await expect(page.getByTestId('masked-phone')).toHaveValue(/•/);
    await page.getByLabel('Full name').fill('Lakshmi Narayanan R');
    await page.getByRole('button', { name: 'Save details' }).click();
    await expect(page.getByText('Profile saved.')).toBeVisible();
    await page.goto('/account/security');
    await expect(page.locator('[data-testid="session-row"][data-current="true"]')).toBeVisible();
    await page.goto('/account/notifications');
    await expect(page.getByTestId('critical-always')).toBeVisible();
  });

  test('help: search, article, ticket; changelog and status', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/help');
    await page.getByLabel('Search help articles').fill('whatsapp');
    await page.getByTestId('help-article-link').first().click();
    await expect(page.getByTestId('help-article')).toBeVisible();
    await page.goto('/help');
    await page.getByLabel('What went wrong?').fill('Tray camera at Mylapore showing black');
    await page.getByTestId('send-ticket').click();
    await expect(page.getByTestId('ticket-created')).toBeVisible();
    await page.goto('/changelog');
    await expect(page.getByTestId('changelog-entry').first()).toBeVisible();
    await page.goto('/status');
    await expect(page.getByTestId('status-overall')).toBeVisible();
  });

  test('welcome: an owner who has set up resumes at the first missing step', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/welcome');
    await expect(page.getByTestId('step-recipients')).toBeVisible();
    await page.getByTestId('welcome-skip').click();
    await expect(page.getByTestId('wa-preview')).toBeVisible();
  });
});

test.describe('auth-shared: accessibility (axe-core, WCAG 2.2 AA) in dark and light', () => {
  test.use({ bypassCSP: true });
  test.beforeEach(async ({ page }) => resetMock(page));
  const PUBLIC = [`/verify?h=${DEMO_HASH}`, '/share/demo-live', '/proof/demo-proof', '/privacy-request/LJ-TNR-01', '/login/otp', '/forgot-password', '/locked'];
  const APP = ['/inbox', '/account', '/account/security', '/account/notifications', '/help', '/help/whatsapp-alerts', '/changelog', '/status', '/welcome'];
  for (const theme of ['dark', 'light'] as const) {
    test(`public pages have no serious violations (${theme})`, async ({ page }) => {
      await useTheme(page, theme);
      for (const path of PUBLIC) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        expect(await axe(page), `${theme} ${path}`).toEqual([]);
      }
    });
    test(`signed-in pages have no serious violations (${theme})`, async ({ page }) => {
      test.setTimeout(120_000);
      await useTheme(page, theme);
      await login(page, USERS.owner);
      for (const path of APP) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        expect(await axe(page), `${theme} ${path}`).toEqual([]);
      }
    });
  }
});

test.describe('@mobile auth-shared at 360px', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  test('@mobile public pages do not scroll sideways', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    for (const path of [`/verify?h=${DEMO_HASH}`, '/share/demo-live', '/proof/demo-proof', '/privacy-request/LJ-TNR-01', '/login', '/login/otp', '/mfa/setup', '/forgot-password', '/locked']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await noHorizontalScroll(page, path);
    }
  });

  test('@mobile signed-in pages do not scroll sideways', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.owner);
    for (const path of ['/inbox', '/account', '/account/security', '/account/notifications', '/help', '/changelog', '/status', '/welcome']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await noHorizontalScroll(page, path);
    }
  });

  test('@mobile Tamil text does not overflow at 360px', async ({ page }) => {
    test.setTimeout(120_000);
    await useTamil(page);
    await page.setViewportSize({ width: 360, height: 740 });
    for (const path of ['/verify', '/privacy-request/KV-CBE-02', '/share/demo-kaveri', '/proof/demo-proof']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await noHorizontalScroll(page, `ta ${path}`);
    }
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'மின்னஞ்சல்' }).fill(USERS.manager);
    await page.getByRole('textbox', { name: 'கடவுச்சொல்' }).fill('WatchMAN@demo1');
    await page.getByRole('button', { name: 'உள்நுழை' }).click();
    await page.waitForURL(/\/dashboard/);
    for (const path of ['/inbox', '/account', '/account/security', '/account/notifications', '/help', '/help/camera-offline', '/changelog', '/status']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await noHorizontalScroll(page, `ta ${path}`);
    }
  });
});
