import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { login, PASSWORD, resetMock, USERS, baseUrl } from './helpers';

/** UI v2 design sample: operations dashboard, alert detail, live wall, shell (⌘K, inbox) and the styleguide. */
const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const ALERT_1 = '/alerts/00000000-0000-4000-8008-000000000001';
const LOGISTICS_OWNER = 'owner@kaveri-logistics.in';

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
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.beforeEach(async ({ page }) => resetMock(page));

test.describe('operations dashboard', () => {
  test('KPIs, range switch, triage with inline acknowledge + undo, site health and live wall preview', async ({ page }) => {
    await login(page, USERS.owner);
    const dash = page.getByTestId('dashboard');
    await expect(dash.getByRole('region', { name: 'Key numbers' }).getByText('Open alerts')).toBeVisible();
    const cards = page.getByTestId('triage-list').getByTestId('alert-card');
    await expect(cards).toHaveCount(5);
    await expect(cards.first()).toHaveAttribute('data-severity', 'critical');
    await expect(dash.getByRole('link', { name: /Anna Nagar Showroom 4\/4/ })).toBeVisible();
    await expect(dash.getByTestId('wall-tile')).toHaveCount(4);
    await expect(dash.getByTestId('vertical-jewellery')).toBeVisible();

    await dash.getByRole('radio', { name: '7d' }).click();
    await expect(dash.getByText('Alerts · 7d')).toBeVisible();
    await expect(dash.getByText('vs previous 7 days').first()).toBeVisible();

    // optimistic acknowledge, then undo before anything is sent
    await cards.first().getByRole('button', { name: 'OK, seen' }).click();
    await expect(cards).toHaveCount(4);
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(cards).toHaveCount(5);

    // acknowledge for real: committed once the undo window closes, the sidebar count follows
    await cards.first().getByRole('button', { name: 'OK, seen' }).click();
    await expect(cards).toHaveCount(4);
    await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Alerts' })).toContainText('4', { timeout: 15_000 });
  });

  test('logistics tenants get the gate & dock block', async ({ page }) => {
    await login(page, LOGISTICS_OWNER);
    await expect(page.getByTestId('vertical-logistics')).toBeVisible();
    await expect(page.getByTestId('vertical-logistics').getByText('Latest at the gate')).toBeVisible();
    await expect(page.getByTestId('vertical-jewellery')).toHaveCount(0);
    await expect(page.getByTestId('triage-list').getByText('Smoke detected near Dock 3')).toBeVisible();
  });

  test('site scope filters the dashboard and persists', async ({ page }) => {
    await login(page, USERS.owner);
    await page.getByTestId('scope-switcher').click();
    await page.getByRole('button', { name: /Mylapore Branch/ }).click();
    await expect(page.getByText('What needs your attention right now at Mylapore Branch.')).toBeVisible();
    await expect(page.getByTestId('dashboard').getByText('T. Nagar Showroom')).toHaveCount(0);
    await page.reload();
    await expect(page.getByText('What needs your attention right now at Mylapore Branch.')).toBeVisible();
  });
});

test.describe('alert detail', () => {
  test('player keyboard, markers, AI verification, escalation chain and related events', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto(ALERT_1);
    await expect(page.getByRole('heading', { level: 1, name: 'Tray out for 14 min at Counter 2' })).toBeVisible();
    const player = page.getByTestId('video-player');
    await expect(player.getByTestId('demo-footage')).toBeVisible();
    await expect(player.getByTestId('video-marker')).toHaveCount(3);
    await player.focus();
    await page.keyboard.press('ArrowRight');
    await expect(player.getByTestId('player-time')).toContainText('00:05');
    await page.keyboard.press('.');
    await expect(player.getByTestId('player-time')).toContainText('frame 126');
    await page.keyboard.press(']');
    await expect(player.getByTestId('player-speed')).toContainText('1.5×');
    await page.keyboard.press('Space');
    await expect(player).toHaveAttribute('data-playing', 'true');
    await page.keyboard.press('k');
    await expect(player).toHaveAttribute('data-playing', 'false');

    await expect(page.getByTestId('verification-panel')).toContainText('vertex-gemini');
    await expect(page.getByTestId('verification-panel')).toContainText('86%');
    const chain = page.getByTestId('escalation-progress');
    await expect(chain.getByText('no answer')).toBeVisible();
    await expect(chain.getByTestId('escalation-countdown')).toContainText(/Next in|Due now/);
    await expect(page.getByTestId('related-events').getByRole('listitem').first()).toBeVisible();
  });

  test('J / K move through open alerts, A acknowledges with an undo toast', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto(ALERT_1);
    await expect(page.getByText('1 of 5')).toBeVisible();
    await page.keyboard.press('j');
    await expect(page).toHaveURL(/000000000002$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Customer alone with open tray' })).toBeVisible();
    await page.keyboard.press('k');
    await expect(page).toHaveURL(/000000000001$/);
    await expect(page.getByTestId('ack-button')).toBeVisible();

    await page.keyboard.press('a');
    await expect(page.getByText('Alert acknowledged.')).toBeVisible();
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('respond-card').getByText('You have 5 seconds to undo')).toBeVisible();
    await expect(page.getByTestId('alert-detail').locator('[data-status="open"]').first()).toBeVisible();
  });

  test('an edit conflict (412) rolls the response back and explains why', async ({ page }) => {
    await login(page, USERS.owner);
    await page.route('**/api/v1/alerts/*/real-incident', (route) => route.fulfill({ status: 412, contentType: 'application/problem+json', body: JSON.stringify({ title: 'version_conflict', status: 412 }) }));
    await page.goto(ALERT_1);
    await page.getByTestId('real-incident-button').click();
    await expect(page.getByTestId('conflict-notice')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('alert-detail').locator('[data-status="open"]').first()).toBeVisible();
  });

  test('viewers can look but not respond', async ({ page }) => {
    await login(page, USERS.viewer);
    await page.goto(ALERT_1);
    await expect(page.getByText('View only')).toBeVisible();
    await expect(page.getByTestId('ack-button')).toHaveCount(0);
  });
});

test.describe('live wall', () => {
  test('layouts, status overlays, filters and fullscreen wall mode', async ({ page }) => {
    await login(page, USERS.owner);
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Live wall' }).click();
    await expect(page).toHaveURL(/\/live/);
    await expect(page.getByTestId('snapshot-mode-chip')).toContainText('Live preview — snapshot mode');
    const tiles = page.getByTestId('wall-tile');
    await expect(tiles).toHaveCount(9);
    await page.getByRole('radiogroup', { name: 'Wall layout' }).getByRole('radio', { name: '16' }).click();
    await expect(tiles).toHaveCount(16);
    await expect(page).toHaveURL(/layout=16/);
    await expect(page.locator('[data-testid="wall-tile"] [data-state="offline"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="wall-tile"] [data-state="tampered"]')).toHaveCount(1);

    await page.getByRole('radio', { name: /Issues/ }).click();
    await expect(tiles).toHaveCount(3);
    await page.getByRole('radio', { name: 'All', exact: true }).click();

    await page.getByTestId('wall-fullscreen').click();
    const wall = page.locator('[data-testid="live-wall"][data-fullscreen="true"]');
    await expect(wall).toBeVisible();
    await expect(wall.getByTestId('wall-tile')).toHaveCount(16);
    await page.keyboard.press('Escape');
    await expect(wall).toHaveCount(0);
  });

  test('tiles can be rearranged from the keyboard and the order persists', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/live?layout=4');
    const tiles = page.getByTestId('wall-tile');
    await expect(tiles).toHaveCount(4);
    const first = await tiles.first().getAttribute('aria-label');
    await tiles.first().focus();
    await page.keyboard.press('Alt+ArrowRight');
    await expect(tiles.nth(1)).toHaveAttribute('aria-label', first!);
    await page.reload();
    await expect(page.getByTestId('wall-tile').nth(1)).toHaveAttribute('aria-label', first!);
  });
});

test.describe('shell', () => {
  test('⌘K palette navigates, finds alerts and switches theme', async ({ page }) => {
    await login(page, USERS.owner);
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Search and commands' });
    await expect(palette).toBeVisible();
    await palette.getByRole('combobox').fill('tray out');
    const hit = palette.getByRole('option', { name: /Tray out for 14 min at Counter 2/ });
    await expect(hit).toBeVisible();
    // Alert results load after the static commands, so the highlighted row can still move when Enter is pressed: pick it directly.
    await hit.click();
    await expect(page).toHaveURL(/\/alerts\/0000/);

    await page.getByTestId('palette-trigger').click();
    await palette.getByRole('combobox').fill('light theme');
    await page.keyboard.press('Enter');
    await expect(page.locator('html')).toHaveClass(/light/);

    await page.keyboard.press('/');
    await palette.getByRole('combobox').fill('live wall');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/live/);
  });

  test('notification inbox: unread badge, open an item, mark all read', async ({ page }) => {
    await login(page, USERS.owner);
    const bell = page.getByTestId('notifications-bell');
    await expect(bell).toHaveAccessibleName(/4 unread/);
    await bell.click();
    const inbox = page.getByTestId('notifications-popover');
    await expect(inbox.getByText('Locker camera view blocked')).toBeVisible();
    await inbox.getByRole('button', { name: 'Mark all read' }).click();
    await expect(bell).toHaveAccessibleName('Notifications');
    await inbox.getByRole('button', { name: /Customer alone with open tray/ }).click();
    await expect(page).toHaveURL(/000000000002$/);
  });

  test('sidebar collapses to icons and remembers it', async ({ page }) => {
    await login(page, USERS.owner);
    await page.getByRole('button', { name: 'Collapse sidebar' }).click();
    await expect(page.locator('aside[data-collapsed="true"]')).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible();
  });

  test('offline banner appears when the connection drops', async ({ page, context }) => {
    await login(page, USERS.owner);
    await context.setOffline(true);
    await expect(page.getByTestId('offline-banner')).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId('offline-banner')).toHaveCount(0, { timeout: 30_000 });
  });
});

test.describe('styleguide', () => {
  test('is available in the demo build and exercises the data grid', async ({ page }) => {
    await login(page, USERS.owner);
    await page.goto('/styleguide');
    await expect(page.getByRole('heading', { level: 1, name: 'Design system' })).toBeVisible();
    const grid = page.getByTestId('styleguide-grid');
    await expect(grid.getByTestId('grid-row')).toHaveCount(8);
    await grid.getByRole('searchbox').fill('Customer alone');
    await expect(page).toHaveURL(/sg\.q=Customer/);
    await expect(grid.getByText(/40 rows of 240/)).toBeVisible();
    await grid.getByTestId('grid-row').first().getByRole('checkbox').click();
    await expect(grid.getByRole('toolbar', { name: 'Bulk actions' })).toContainText('1 selected');
  });
});

test.describe('accessibility of the sample screens (axe-core, WCAG 2.2 AA)', () => {
  test.use({ bypassCSP: true });
  for (const theme of ['dark', 'light'] as const) {
    for (const path of ['/dashboard', ALERT_1, '/live', '/styleguide']) {
      test(`no serious/critical violations on ${path} (${theme})`, async ({ page }) => {
        await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
        await login(page, USERS.owner);
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle');
        await expect(page.locator('html')).toHaveClass(new RegExp(theme));
        expect(await seriousViolations(page)).toEqual([]);
      });
    }
  }
  test('open overlays are accessible too (palette, inbox)', async ({ page }) => {
    await login(page, USERS.owner);
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: 'Search and commands' })).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await page.getByTestId('notifications-bell').click();
    await expect(page.getByTestId('notifications-popover')).toBeVisible();
    expect(await seriousViolations(page)).toEqual([]);
  });
});

test.describe('@mobile sample screens at 360px', () => {
  for (const path of ['/dashboard', ALERT_1, '/live', '/styleguide']) {
    test(`@mobile no horizontal scroll on ${path}`, async ({ page }) => {
      await page.setViewportSize({ width: 360, height: 740 });
      await login(page, USERS.owner);
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  }

  test('@mobile Tamil renders without overflow on the sample screens', async ({ page, context }) => {
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: baseUrl() }]);
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/login');
    await page.getByRole('textbox', { name: 'மின்னஞ்சல்' }).fill(USERS.manager);
    await page.getByRole('textbox', { name: 'கடவுச்சொல்' }).fill(PASSWORD);
    await page.getByRole('button', { name: 'உள்நுழை' }).click();
    await page.waitForURL(/\/dashboard/);
    for (const path of ['/dashboard', ALERT_1, '/live']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await overflow(page), path).toBeLessThanOrEqual(0);
    }
    await expect(page.getByRole('heading', { level: 1, name: 'நேரலை சுவர்' })).toBeVisible();
  });

  test('@mobile the alert can be acknowledged with touch-sized controls', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.owner);
    await page.goto(ALERT_1);
    const ack = page.getByTestId('ack-button');
    await ack.scrollIntoViewIfNeeded();
    expect((await ack.boundingBox())!.height).toBeGreaterThanOrEqual(36);
    await ack.click();
    await expect(page.getByText('Alert acknowledged.')).toBeVisible();
  });
});
