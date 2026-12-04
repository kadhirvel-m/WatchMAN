import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { login, resetMock, USERS } from './helpers';

const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const BASE = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;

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

const overflowOf = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe('configure: main flows', () => {
  test.beforeEach(async ({ page }) => {
    await resetMock(page);
    await login(page, USERS.owner);
  });

  test('sites list → site detail tabs', async ({ page }) => {
    await page.goto('/sites');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.getByRole('link', { name: /T\. ?Nagar/ }).first().click();
    await expect(page).toHaveURL(/\/sites\/[0-9a-f-]+/);
    await expect(page.getByRole('tab').first()).toBeVisible();
  });

  test('creating an API key reveals the secret once and lists the key', async ({ page }) => {
    await page.goto('/api-keys/new');
    await page.waitForLoadState('networkidle');
    await page.getByTestId('key-name').fill('E2E insurer feed');
    await page.getByTestId('key-scopes').getByRole('checkbox', { name: 'alert:read' }).click();
    await page.getByTestId('key-create').click();
    await expect(page.getByTestId('secret')).toBeVisible();
    await expect(page.getByTestId('secret-done')).toBeDisabled();
    await page.getByTestId('secret-stored').click();
    await page.getByTestId('secret-done').click();
    await expect(page).toHaveURL(/\/api-keys$/);
    await expect(page.getByText('E2E insurer feed').first()).toBeVisible();
  });

  test('webhook create requires https and shows a signing secret', async ({ page }) => {
    await page.goto('/webhooks');
    await page.waitForLoadState('networkidle');
    await page.getByTestId('new-webhook').click();
    await page.getByTestId('webhook-name').fill('E2E CRM');
    await page.getByTestId('webhook-url').fill('http://crm.example.in/hook');
    await page.getByTestId('webhook-create').click();
    await expect(page.getByTestId('webhook-url')).toHaveAttribute('aria-invalid', 'true');
    await page.getByTestId('webhook-url').fill('https://crm.example.in/hook');
    await page.getByTestId('webhook-create').click();
    await expect(page.getByTestId('secret')).toContainText('whsec_');
  });

  test('escalation chain list and builder', async ({ page }) => {
    await page.goto('/escalation-chains');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.getByRole('row', { name: /Night watch — safe room/ }).first().click();
    await expect(page).toHaveURL(/\/escalation-chains\/[0-9a-f-]+/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Night watch');
  });

  test('integration hub → connector detail → runs', async ({ page }) => {
    await page.goto('/integrations');
    await page.getByRole('row', { name: /eSSL biometric attendance/ }).first().click();
    await expect(page).toHaveURL(/\/integrations\/[0-9a-f-]+/);
    await page.getByRole('tab', { name: /mapping/i }).click();
    await expect(page.getByTestId('mapping-fields')).toBeVisible();
  });

  test('robbery mode setup previews the flow', async ({ page }) => {
    await page.goto('/emergency');
    await page.getByTestId('robbery-card').click();
    await expect(page).toHaveURL(/\/emergency\/setup/);
    await expect(page.getByTestId('robbery-preview')).toBeVisible();
  });

  test('camera zone editor opens from the cameras list', async ({ page }) => {
    await page.goto('/cameras');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const first = page.getByRole('link', { name: /Counter|Entrance|Safe|Strong|Gate|Dock/ }).first();
    await first.click();
    await expect(page).toHaveURL(/\/cameras\/[0-9a-f-]+/);
  });

  test('viewer sees the API keys page read-only', async ({ page }) => {
    await login(page, USERS.viewer);
    await page.goto('/api-keys');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByTestId('new-api-key')).toHaveCount(0);
  });
});

const AXE_PATHS = ['/sites', '/recorders', '/schedules', '/escalation-chains', '/integrations', '/api-keys', '/webhooks', '/emergency/setup', '/notifications/quiet-hours'];

for (const theme of ['dark', 'light'] as const) {
  test.describe(`configure: axe (${theme})`, () => {
    test.use({ bypassCSP: true });
    test.beforeEach(async ({ page }) => {
      await resetMock(page);
      await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
      await login(page, USERS.owner);
    });
    for (const path of AXE_PATHS) {
      test(`${theme}: no serious/critical violations on ${path}`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp(theme));
        await page.waitForLoadState('networkidle');
        expect(await axeViolations(page)).toEqual([]);
      });
    }
  });
}

test.describe('@mobile configure at 360px', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  test('@mobile no horizontal scroll on configure screens', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.owner);
    for (const path of ['/sites', '/recorders', '/schedules', '/escalation-chains', '/notifications', '/integrations', '/api-keys', '/webhooks', '/emergency/setup', '/emergency/drills', '/deterrence', '/edge-boxes']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await overflowOf(page), path).toBeLessThanOrEqual(0);
    }
  });

  test('@mobile Tamil configure screens do not overflow at 360px', async ({ page, context }) => {
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: BASE }]);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'மின்னஞ்சல்' }).fill(USERS.owner);
    await page.getByRole('textbox', { name: 'கடவுச்சொல்' }).fill('WatchMAN@demo1');
    await page.getByRole('button', { name: 'உள்நுழை' }).click();
    await page.waitForURL(/\/(mfa|dashboard)/);
    if (page.url().includes('/mfa')) {
      await page.getByRole('textbox').first().fill('123456');
      await page.keyboard.press('Enter');
      await page.waitForURL(/\/dashboard/);
    }
    for (const path of ['/sites', '/escalation-chains', '/notifications/quiet-hours', '/integrations', '/api-keys/new', '/emergency/setup']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await overflowOf(page), path).toBeLessThanOrEqual(0);
    }
  });
});
