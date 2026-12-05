import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { login, resetMock, USERS } from './helpers';

// Dealer portal and technician screens (UI v2, area dealer-tech).
const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const JOB_INSTALL = '00000000-0000-4000-8603-000000000001'; // Anna Nagar install, today
const JOB_RECORDER = '00000000-0000-4000-8603-000000000002'; // T. Nagar, auto-opened by recorder health
const BASE = process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;

const DEALER_ROUTES = ['/dealer', '/dealer/leads', '/dealer/leads/new', '/dealer/customers', '/dealer/onboard', '/dealer/commissions', '/dealer/payouts', '/dealer/devices', '/dealer/support', '/dealer/training', '/dealer/profile'];
const TECH_ROUTES = ['/tech', `/tech/jobs/${JOB_RECORDER}`, `/tech/surveys/${JOB_INSTALL}`, `/tech/jobs/${JOB_INSTALL}/checklist`, `/tech/jobs/${JOB_RECORDER}/commissioning`, `/tech/jobs/${JOB_RECORDER}/placement`, '/tech/offline', '/tech/parts', '/tech/profile'];

async function seriousViolations(page: Page): Promise<string[]> {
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

test.beforeEach(async ({ page }) => resetMock(page));

test.describe('dealer portal', () => {
  test('dealer adds a lead, opens it and converts it through the onboarding wizard', async ({ page }) => {
    await login(page, USERS.dealer, /\/dealer/);
    await page.goto('/dealer/leads');
    await page.getByTestId('lead-add').click();
    await page.getByRole('textbox', { name: /Business/ }).fill('Madurai Thanga Maaligai');
    await page.getByRole('textbox', { name: /Owner mobile/ }).fill('98765 33333');
    await page.getByTestId('lead-save').click();
    await expect(page.getByText('Lead Madurai Thanga Maaligai added.')).toBeVisible();
    await page.getByTestId('lead-row').filter({ hasText: 'Madurai Thanga Maaligai' }).getByRole('link').first().click();
    await expect(page.getByRole('heading', { level: 1, name: /Madurai Thanga Maaligai/ })).toBeVisible();
    await page.getByTestId('lead-convert').click();
    await expect(page).toHaveURL(/\/dealer\/onboard\?lead=/);
    await expect(page.getByRole('textbox', { name: 'Business' })).toHaveValue('Madurai Thanga Maaligai');
    await page.getByRole('textbox', { name: 'City' }).fill('Madurai');
    await page.getByTestId('onboard-next').click();
    await page.getByRole('textbox', { name: 'Owner name' }).fill('M. Selvi');
    await page.getByTestId('onboard-next').click();
    await page.getByTestId('onboard-next').click();
    await page.getByRole('checkbox').click();
    await page.getByTestId('onboard-submit').click();
    await expect(page.getByRole('link', { name: 'Open customer' })).toBeVisible();
  });

  test('dealer sees customer health but not restricted recorder data, and raises a ticket for the customer', async ({ page }) => {
    await login(page, USERS.dealer, /\/dealer/);
    await page.goto('/dealer/customers');
    await page.getByRole('link', { name: 'Lakshmi Jewellers' }).first().click();
    await expect(page.getByRole('heading', { level: 1, name: 'Lakshmi Jewellers' })).toBeVisible();
    await page.getByRole('tab', { name: 'Recorder health' }).click();
    await expect(page.getByText('Detailed DVR health is not shared with dealers')).toBeVisible();

    await page.goto('/dealer/support');
    await page.getByTestId('ticket-new').click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('combobox', { name: 'Customer' }).selectOption({ label: 'Lakshmi Jewellers' });
    await sheet.getByRole('textbox', { name: 'What is wrong?' }).fill('Counter 2 camera blurry since rain');
    await sheet.getByTestId('ticket-save').click();
    await expect(page.getByText('Counter 2 camera blurry since rain').first()).toBeVisible();
  });

  test('dealer training progress and read-only profile', async ({ page }) => {
    await login(page, USERS.dealer, /\/dealer/);
    await page.goto('/dealer/training');
    const lesson = page.getByRole('list', { name: 'Lessons' }).getByRole('button').first();
    await lesson.click();
    await expect(lesson).toHaveAttribute('aria-pressed', 'true');
    await page.goto('/dealer/profile');
    await expect(page.getByTestId('profile-readonly')).toBeVisible();
  });
});

test.describe('technician', () => {
  test('technician opens an auto-opened job, gets the connector code and works the checklist', async ({ page }) => {
    await login(page, USERS.tech, /\/tech/);
    await page.goto(`/tech/jobs/${JOB_RECORDER}`);
    await expect(page.getByText('Recorder health problem')).toBeVisible();
    await page.getByTestId('enrollment-code').click();
    await expect(page.getByTestId('enrollment-value')).toHaveText(/\S{4,}/);

    await page.goto(`/tech/jobs/${JOB_INSTALL}/checklist`);
    await expect(page.getByTestId('checklist-progress')).toHaveText('4 of 11 done');
    await expect(page.getByTestId('checklist-submit')).toBeDisabled();
    await page.getByRole('checkbox', { name: /Plug the WireGuard connector/ }).click();
    await expect(page.getByTestId('checklist-progress')).toHaveText('5 of 11 done');
    const sig = page.getByTestId('signature-card');
    const pad = sig.getByTestId('signature-pad');
    const box = (await pad.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 60);
    await page.mouse.down();
    await page.mouse.move(box.x + 90, box.y + 30, { steps: 5 });
    await page.mouse.move(box.x + 160, box.y + 70, { steps: 5 });
    await page.mouse.up();
    await sig.getByTestId('signature-save').click();
    await expect(page.getByTestId('signature-done')).toContainText('Signed by Lakshmi Narayanan');
  });

  test('technician tests the recorder, scores placement and opens a stream test', async ({ page }) => {
    await login(page, USERS.tech, /\/tech/);
    await page.goto(`/tech/jobs/${JOB_RECORDER}/commissioning`);
    await page.getByRole('textbox', { name: 'IP address' }).fill('192.0.2.10');
    await page.getByLabel('Password').fill('secret');
    await page.getByTestId('recorder-test').click();
    await expect(page.getByTestId('recorder-result')).toContainText('Could not reach the recorder');
    await page.getByRole('tab', { name: /Cameras/ }).click();
    await page.getByTestId('camera-snapshot').first().click();
    await expect(page.getByRole('dialog').getByTestId('snapshot-image').or(page.getByRole('dialog').getByTestId('snapshot-offline'))).toBeVisible();
    await page.keyboard.press('Escape');

    await page.goto(`/tech/jobs/${JOB_RECORDER}/placement`);
    await page.getByTestId('placement-score').click();
    await expect(page.getByTestId('placement-result')).toBeVisible();
  });

  test('technician saves while offline and syncs from the offline queue', async ({ page, context }) => {
    await login(page, USERS.tech, /\/tech/);
    await page.goto(`/tech/surveys/${JOB_RECORDER}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Site survey' })).toBeVisible();
    await context.setOffline(true);
    await page.getByRole('textbox', { name: 'Notes' }).fill('Channel 4 cable re-crimped');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByText('Saved on this phone. It will sync when you are back online.')).toBeVisible();
    await context.setOffline(false);
    await page.goto('/tech/offline');
    await expect(page.getByTestId('queue-item').or(page.getByText('All synced'))).toBeVisible();
    // A click that lands before hydration is dropped; retry until the queue drains.
    await expect(async () => {
      if (await page.getByTestId('queue-item').count()) await page.getByTestId('sync-now').click();
      await expect(page.getByText('All synced')).toBeVisible({ timeout: 2_000 });
    }).toPass();
  });
});

test.describe('accessibility of dealer and technician screens (axe-core, WCAG 2.2 AA)', () => {
  test.use({ bypassCSP: true });
  for (const theme of ['dark', 'light'] as const) {
    test(`dealer screens have no serious/critical violations (${theme})`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
      await login(page, USERS.dealer, /\/dealer/);
      for (const path of DEALER_ROUTES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(page.locator('html')).toHaveClass(new RegExp(theme));
        expect(await seriousViolations(page), path).toEqual([]);
      }
    });
    test(`technician screens have no serious/critical violations (${theme})`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
      await login(page, USERS.tech, /\/tech/);
      for (const path of TECH_ROUTES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle');
        expect(await seriousViolations(page), path).toEqual([]);
      }
    });
  }
});

test.describe('@mobile dealer and technician screens at 360px', () => {
  test('@mobile dealer screens have no horizontal scroll', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.dealer, /\/dealer/);
    for (const path of DEALER_ROUTES) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await overflowOf(page), path).toBeLessThanOrEqual(0);
    }
  });

  test('@mobile technician screens have no horizontal scroll', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.tech, /\/tech/);
    for (const path of TECH_ROUTES) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      expect(await overflowOf(page), path).toBeLessThanOrEqual(0);
    }
  });

  test('@mobile Tamil text does not overflow on dealer and technician screens', async ({ page, context }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 360, height: 740 });
    for (const [user, landing, routes] of [[USERS.dealer, /\/dealer/, DEALER_ROUTES], [USERS.tech, /\/tech/, TECH_ROUTES]] as const) {
      await context.clearCookies();
      await login(page, user, landing);
      await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: BASE }]);
      for (const path of routes) {
        await page.goto(path);
        await expect(page.locator('html')).toHaveAttribute('lang', 'ta');
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        expect(await overflowOf(page), path).toBeLessThanOrEqual(0);
      }
    }
  });
});
