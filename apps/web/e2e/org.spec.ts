import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { login, resetMock, USERS } from './helpers';

const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const BASE = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;

async function noHorizontalScroll(page: Page, path: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, path).toBeLessThanOrEqual(0);
}

test.describe('org: main flows', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  test('privacy request: verify, then erasure blocked by a legal hold, then release the hold', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/privacy');
    await expect(page.getByRole('heading', { level: 1, name: 'Privacy requests' })).toBeVisible();
    await page.getByRole('row', { name: /Selvam P/ }).click();
    await expect(page).toHaveURL(/\/privacy\/[0-9a-f-]+$/);
    await page.getByTestId('execute').click();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('textbox').fill('erase permanently');
    await dialog.getByRole('button', { name: 'Erase data' }).click();
    await expect(page.getByTestId('hold-block')).toContainText('HR-2026-07');

    await page.getByRole('link', { name: 'View legal holds' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Legal holds' })).toBeVisible();
    await page.getByRole('row', { name: /HR-2026-07/ }).click();
    await page.getByTestId('release-hold').click();
    const release = page.getByRole('alertdialog');
    await release.getByRole('textbox').fill('release hold');
    await release.getByRole('button', { name: 'Release hold' }).click();
    await expect(page.getByText('Released', { exact: true }).first()).toBeVisible();
  });

  test('legal hold can be placed from the list', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/legal-holds');
    // The button is server-rendered: wait until the page has hydrated, or the click can land before React listens.
    await page.waitForLoadState('networkidle');
    await page.getByTestId('place-hold').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox', { name: 'What to keep' }).click();
    await page.getByRole('option', { name: 'Entire organisation' }).click();
    await dialog.getByRole('textbox', { name: /Reason/ }).fill('Court order from Chennai district court');
    await dialog.getByRole('textbox', { name: /Case reference/ }).fill('OS 118/2026');
    await dialog.getByTestId('place-hold-submit').click();
    await expect(page.getByRole('heading', { level: 1, name: 'OS 118/2026' })).toBeVisible();
  });

  test('audit log shows the human label and the exact code, and opens an entry', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/audit');
    await expect(page.getByRole('cell', { name: 'member.invite', exact: true }).first()).toBeVisible();
    await expect(page.getByText('Invited a team member').first()).toBeVisible();
    await page.getByRole('combobox', { name: 'Resource' }).click();
    await page.getByRole('option', { name: 'Legal holds' }).click();
    await expect(page.getByRole('cell', { name: 'member.invite', exact: true })).toHaveCount(0);
    await page.getByRole('cell', { name: /^legal_hold\./ }).first().click();
    await expect(page.getByTestId('row-hash')).toBeVisible();
  });

  test('support: raise a ticket and reply in the thread', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/support/new');
    await expect(page.getByTestId('attachments-unavailable')).toBeVisible();
    await page.getByRole('textbox', { name: 'Subject' }).fill('Billing counter camera keeps buffering');
    await page.getByTestId('submit-ticket').click();
    await expect(page.getByRole('heading', { level: 1, name: 'Billing counter camera keeps buffering' })).toBeVisible();
    await page.getByRole('textbox', { name: 'Reply' }).fill('It happens every evening after 6 pm.');
    await page.getByTestId('send-reply').click();
    await expect(page.getByText('It happens every evening after 6 pm.')).toBeVisible();
    await page.getByTestId('close-ticket').click();
    await expect(page.getByTestId('reopen')).toBeVisible();
  });

  test('plan change previews proration before confirming', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/billing/plan');
    await expect(page.getByTestId('confirm-plan')).toBeDisabled();
    await page.getByRole('radio').and(page.locator('[aria-checked="false"]')).first().click();
    await expect(page.getByText('Charge for this month')).toBeVisible();
    await expect(page.getByTestId('confirm-plan')).toBeEnabled();
  });

  test('single sign-on validates before saving', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/sso');
    await page.getByRole('switch', { name: 'Allow sign-in with SSO' }).click();
    await page.getByTestId('save-sso').click();
    await expect(page.getByText('This field is required.').first()).toBeVisible();
    await page.getByRole('textbox', { name: 'Issuer URL' }).fill('https://accounts.google.com');
    await page.getByRole('textbox', { name: 'Client ID' }).fill('watchman-web');
    await page.getByTestId('save-sso').click();
    await expect(page.getByText('SSO on')).toBeVisible();
  });

  test('a viewer cannot open org administration', async ({ page }) => {
    await login(page, USERS.viewer);
    for (const path of ['/roles', '/billing/plan', '/legal-holds', '/sso']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).not.toHaveText(/Roles|Change plan|Legal holds|Single sign-on/);
    }
  });
});

test.describe('org: accessibility (axe, both themes)', () => {
  test.use({ bypassCSP: true });
  test.beforeEach(async ({ page }) => resetMock(page));
  const PATHS = ['/users', '/roles', '/staff', '/billing', '/billing/invoices', '/privacy', '/privacy/signage', '/legal-holds', '/audit', '/support', '/sso'];
  for (const theme of ['dark', 'light'] as const) {
    test(`no serious/critical violations on org screens (${theme})`, async ({ page }) => {
      await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
      await login(page, USERS.owner);
      for (const path of PATHS) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.locator('html')).toHaveClass(new RegExp(theme));
        await page.waitForLoadState('networkidle');
        await page.evaluate(AXE);
        const violations = await page.evaluate(async () => {
          // @ts-expect-error -- injected global
          const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
          return r.violations
            .filter((v: { impact: string }) => v.impact === 'serious' || v.impact === 'critical')
            .map((v: { id: string; nodes: { target: string[] }[] }) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
        });
        expect(violations, `${path} (${theme})`).toEqual([]);
      }
    });
  }
});

test.describe('@mobile org screens at 360px', () => {
  test.beforeEach(async ({ page }) => resetMock(page));

  test('@mobile no horizontal scroll on org screens', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.owner);
    for (const path of ['/users', '/users/invite', '/roles', '/staff', '/billing', '/billing/invoices', '/billing/plan', '/privacy', '/privacy/signage', '/legal-holds', '/audit', '/support', '/support/new', '/sso']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await noHorizontalScroll(page, path);
    }
  });

  test('@mobile Tamil org screens do not overflow at 360px', async ({ page, context }) => {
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
    for (const path of ['/users', '/staff', '/billing', '/privacy', '/legal-holds', '/audit', '/support', '/sso']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await noHorizontalScroll(page, path);
    }
  });
});
