import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { login, PASSWORD, resetMock, USERS } from './helpers';

const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const BASE = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;

/** The monitor screens with the most traffic: checked for a11y, 360px layout and Tamil overflow. */
const KEY_ROUTES = ['/dashboard', '/live', '/alerts', '/incidents', '/events', '/reports', '/timeline', '/billing-exceptions', '/footfall', '/attendance', '/watchlist', '/assistant'];

async function overflowOf(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function axeViolations(page: Page) {
  await page.evaluate(AXE);
  return page.evaluate(async () => {
    // @ts-expect-error -- injected global
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
    return r.violations
      .filter((v: { impact: string }) => v.impact === 'serious' || v.impact === 'critical')
      .map((v: { id: string; nodes: { target: string[] }[] }) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  });
}

test.describe('monitor flows', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  test('live wall: tiles rearrange with a mouse drag and the order sticks', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/live');
    const tiles = page.getByTestId('wall-tile');
    await expect(tiles.nth(1)).toBeVisible();
    const first = await tiles.nth(0).getAttribute('aria-label');
    const second = await tiles.nth(1).getAttribute('aria-label');
    const a = (await tiles.nth(0).boundingBox())!;
    const b = (await tiles.nth(1).boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(a.x + a.width / 2 + 20, a.y + a.height / 2, { steps: 4 });
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(tiles.nth(0)).toHaveAttribute('aria-label', second!);
    await expect(tiles.nth(1)).toHaveAttribute('aria-label', first!);
    await page.reload();
    await expect(page.getByTestId('wall-tile').nth(0)).toHaveAttribute('aria-label', second!);
  });

  test('billing exception: open, flag with a note, see it in the list', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/billing-exceptions');
    await page.getByTestId('exception-link').first().click();
    await expect(page).toHaveURL(/\/billing-exceptions\/[^/]+$/);
    await page.getByRole('radio', { name: 'Needs follow-up' }).click();
    await page.getByRole('textbox', { name: 'Note' }).fill('Discount given without approval');
    await page.getByTestId('save-review').click();
    await expect(page.getByText('Flagged for follow-up').first()).toBeVisible();
  });

  test('reports: summary, a PDF report request and the weekly digest', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/reports');
    await expect(page.getByTestId('summary-text')).toBeVisible();
    await page.getByTestId('report-generate').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'Create PDF report' }).click();
    await expect(page.getByText('Report is being prepared')).toBeVisible();
    await page.getByRole('link', { name: /Weekly digest/ }).click();
    await expect(page).toHaveURL(/\/reports\/digest/);
    await expect(page.getByTestId('digest-text')).toBeVisible();
    await page.goto('/reports/logistics');
    await expect(page.getByRole('heading', { level: 1, name: 'This report is not available' })).toBeAttached();
  });

  test('timeline and appearance search load for the owner', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/timeline');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.goto('/search/appearance');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('read-only viewer cannot add to the watchlist', async ({ page }) => {
    await login(page, USERS.viewer);
    await page.goto('/watchlist');
    await expect(page.getByTestId('watch-add')).toBeDisabled();
  });

  test('every monitor route answers without a console error', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/Content Security Policy|Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    await login(page, USERS.owner);
    for (const path of [...KEY_ROUTES, '/clips', '/evidence', '/playback', '/escrow', '/checklists', '/patrol', '/synopsis', '/headcount', '/service-times', '/branches', '/reports/certificates', '/crime-network', '/access-events', '/assistant/history', '/live/shares']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 }), path).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
});

test.describe('monitor accessibility (axe-core, WCAG 2.2 AA)', () => {
  test.use({ bypassCSP: true });
  test.beforeEach(async ({ page }) => resetMock(page));

  for (const theme of ['dark', 'light'] as const) {
    test(`no serious/critical violations in ${theme} theme`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.addInitScript((t) => {
        try {
          localStorage.setItem('theme', t);
        } catch {}
      }, theme);
      await login(page, USERS.owner);
      await expect(page.locator('html')).toHaveClass(new RegExp(theme));
      const found: string[] = [];
      for (const path of KEY_ROUTES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle');
        for (const v of await axeViolations(page)) found.push(`${path} ${v}`);
      }
      expect(found).toEqual([]);
    });
  }
});

test.describe('@mobile monitor at 360px', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  test('@mobile no horizontal scroll on the monitor screens', async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.owner);
    for (const path of KEY_ROUTES) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await overflowOf(page), path).toBeLessThanOrEqual(0);
    }
  });

  test('@mobile Tamil text does not overflow on the monitor screens', async ({ page, context }) => {
    test.setTimeout(180_000);
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: BASE }]);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'மின்னஞ்சல்' }).fill(USERS.owner);
    await page.getByRole('textbox', { name: 'கடவுச்சொல்' }).fill(PASSWORD);
    await page.getByRole('button', { name: 'உள்நுழை' }).click();
    await page.waitForURL(/\/(mfa|dashboard)/);
    if (page.url().includes('/mfa')) {
      await page.getByRole('textbox').first().fill('123456');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/dashboard/);
    }
    for (const path of KEY_ROUTES) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await overflowOf(page), path).toBeLessThanOrEqual(0);
    }
  });
});
