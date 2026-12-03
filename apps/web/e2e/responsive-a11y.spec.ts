import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { login, resetMock, USERS } from './helpers';

const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');

test.describe('@mobile responsive layout at 360px', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  for (const path of ['/dashboard', '/alerts', '/cameras', '/rules', '/emergency', '/reports']) {
    test(`@mobile no horizontal scroll on ${path}`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await login(page, USERS.owner);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  test('@mobile Tamil text does not overflow at 360px', async ({ page, context }) => {
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:3100' }]);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'மின்னஞ்சல்' }).fill(USERS.manager);
    await page.getByRole('textbox', { name: 'கடவுச்சொல்' }).fill('WatchMAN@demo1');
    await page.getByRole('button', { name: 'உள்நுழை' }).click();
    await page.waitForURL(/\/dashboard/);
    for (const path of ['/dashboard', '/alerts', '/emergency', '/notifications']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });

  test('@mobile navigation drawer is keyboard and touch operable', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.owner);
    await page.getByRole('button', { name: 'Open menu' }).click();
    const nav = page.getByRole('dialog').getByRole('navigation', { name: 'Main navigation' });
    await nav.getByRole('link', { name: 'Alerts' }).click();
    await expect(page).toHaveURL(/\/alerts/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('accessibility (axe-core, WCAG 2.2 AA)', () => {
  test.use({ bypassCSP: true });
  test.beforeEach(async ({ page }) => resetMock(page));

  for (const path of ['/login', '/dashboard', '/alerts', '/cameras', '/cameras/new', '/emergency', '/notifications', '/users']) {
    test(`no serious/critical violations on ${path}`, async ({ page }) => {
      if (path !== '/login') await login(page, USERS.owner);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      await page.evaluate(AXE);
      const violations = await page.evaluate(async () => {
        // @ts-expect-error -- injected global
        const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
        return r.violations
          .filter((v: { impact: string }) => v.impact === 'serious' || v.impact === 'critical')
          .map((v: { id: string; nodes: { target: string[] }[] }) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
      });
      expect(violations).toEqual([]);
    });
  }

  test('skip link moves focus to main content', async ({ page }) => {
    await login(page, USERS.owner);
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main')).toBeFocused();
  });
});
