import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { login, resetMock, USERS } from './helpers';

test.beforeEach(async ({ page }) => resetMock(page));

test('super admin switches the AI provider chain for alert verification', async ({ page }) => {
  await login(page, USERS.admin, /\/admin/);
  await expect(page.getByRole('heading', { name: 'Global overview' })).toBeVisible();
  await page.getByRole('link', { name: 'AI providers' }).click();
  await expect(page.getByRole('heading', { name: 'AI providers' })).toBeVisible();

  // provider health derived from recent ai_usage rows
  await expect(page.getByRole('row', { name: /Anthropic Claude/ })).toContainText('Healthy');
  await expect(page.getByRole('row', { name: /^OpenAI/ })).toContainText('Down');

  const policy = page.getByTestId('policy-verify-default');
  await expect(policy.getByRole('listitem').first()).toContainText('Vertex AI Gemini');
  await policy.getByRole('button', { name: 'Move Anthropic Claude up' }).click();
  await expect(policy.getByRole('listitem').first()).toContainText('Anthropic Claude');
  await policy.getByTestId('save-policy').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('Anthropic Claude → Vertex AI Gemini');
  await dialog.getByRole('textbox', { name: /Reason/ }).fill('Vertex latency incident INC-42');
  await dialog.getByRole('button', { name: 'Apply change' }).click();
  await expect(page.getByText('Routing policy updated.')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('policy-verify-default').getByRole('listitem').first()).toContainText('Anthropic Claude');
});

test('support agent can "view as" a tenant read-only (audited)', async ({ page }) => {
  await login(page, USERS.support, /\/admin/);
  await page.goto('/admin/view-as');
  await page.getByRole('combobox', { name: 'Tenant' }).selectOption({ label: 'Lakshmi Jewellers' });
  await page.getByRole('combobox', { name: 'Customer user' }).selectOption({ label: 'Lakshmi Narayanan · Owner' });
  await page.getByRole('textbox', { name: 'Reason' }).fill('Ticket WM-1042 locker camera');
  await page.getByRole('button', { name: 'Start read-only view' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByTestId('view-as-banner')).toContainText('Lakshmi Jewellers');
  await page.goto('/alerts');
  await expect(page.getByTestId('alert-row').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /OK, seen/ })).toHaveCount(0);
  // the BFF rejects writes even if forced from the browser
  const status = await page.evaluate(async () => {
    const r = await fetch('/api/v1/alerts/00000000-0000-4000-8008-000000000001/ack', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    return r.status;
  });
  expect(status).toBe(403);
  await page.getByRole('button', { name: 'End view-as' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  // the impersonation start is in the tenant's audit trail
  await page.goto('/admin/audit');
  await expect(page.getByRole('cell', { name: 'support.impersonation.start', exact: true }).first()).toBeVisible();
});

// ---------------------------------------------------------------------------------------------------------------------
// v2 super-admin flows
// ---------------------------------------------------------------------------------------------------------------------

test('kill-switch flag needs the typed flag key', async ({ page }) => {
  await login(page, USERS.admin, /\/admin/);
  await page.goto('/admin/flags');
  await expect(page.getByRole('heading', { level: 1, name: 'Feature flags' })).toBeVisible();
  const toggle = page.getByRole('switch', { name: 'Turn kill.whatsapp_outbound on or off' });
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  const dialog = page.getByRole('alertdialog');
  const confirm = dialog.getByRole('button', { name: /Turn on/ });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Reason' }).fill('WhatsApp BSP outage, fall back to SMS');
  await dialog.getByRole('textbox', { name: /to confirm/ }).fill('kill.whatsapp_outbound');
  await confirm.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('global emergency mute needs the typed phrase and can be ended', async ({ page }) => {
  await login(page, USERS.admin, /\/admin/);
  await page.goto('/admin/emergency');
  await page.getByRole('radio').first().check();
  await page.getByRole('textbox', { name: 'Reason' }).fill('WhatsApp storm from notifier retry loop, INC-51');
  await page.getByTestId('emergency-trigger').click();
  const dialog = page.getByTestId('emergency-confirm');
  const confirm = page.getByTestId('emergency-confirm-confirm');
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('textbox', { name: /to confirm/ }).fill('MUTE ALL');
  await confirm.click();
  await expect(page.getByRole('button', { name: 'End now' }).first()).toBeVisible();
});

test('support agent answers a ticket with an internal note', async ({ page }) => {
  await login(page, USERS.support, /\/admin/);
  await page.goto('/admin/support');
  await expect(page.getByRole('heading', { level: 1, name: 'Support desk' })).toBeVisible();
  await page.getByRole('link', { name: 'Gate ANPR missing plates on lane 2 since morning' }).click();
  await expect(page.getByText(/keyframe-only mode/)).toBeVisible();
  await page.getByRole('radio', { name: 'Internal note' }).click();
  await page.getByRole('textbox', { name: 'Internal note' }).fill('ISP ticket 88231 raised for lane 2 line');
  await page.getByTestId('ticket-send').click();
  await expect(page.getByText('ISP ticket 88231 raised for lane 2 line')).toBeVisible();
  await page.getByRole('combobox', { name: 'Status' }).selectOption('pending_customer');
  await expect(page.getByText(/Ticket #1047 updated/)).toBeVisible();
  await page.reload();
  await expect(page.getByRole('combobox', { name: 'Status' })).toHaveValue('pending_customer');
});

test('operator closes an alert with a disposition', async ({ page }) => {
  await login(page, USERS.admin, /\/admin/);
  await page.goto('/admin/operator-console');
  const detail = page.getByTestId('operator-detail');
  await detail.getByRole('radio', { name: /False alarm/ }).check();
  await detail.getByTestId('operator-submit').click();
  await expect(page.getByText('Closed as False alarm.')).toBeVisible();
});

test('retention: audit logs keep at least 365 days; duplicates are rejected', async ({ page }) => {
  await login(page, USERS.admin, /\/admin/);
  await page.goto('/admin/retention');
  await page.getByRole('combobox', { name: 'Data class' }).selectOption('audit_logs');
  await page.getByRole('spinbutton', { name: 'Keep (days)' }).fill('90');
  await page.getByRole('button', { name: 'Add policy' }).click();
  await expect(page.getByText('Enter whole days between 365 and 3650.')).toBeVisible();
  await page.getByRole('spinbutton', { name: 'Keep (days)' }).fill('400');
  await page.getByRole('button', { name: 'Add policy' }).click();
  await expect(page.getByText(/already exists in this scope/)).toBeVisible();
});

test('maintenance window is scheduled and cancelled', async ({ page }) => {
  await login(page, USERS.admin, /\/admin/);
  await page.goto('/admin/maintenance/new');
  await page.getByRole('combobox', { name: 'Customer' }).selectOption({ label: 'Lakshmi Jewellers' });
  await page.getByRole('textbox', { name: 'Reason' }).fill('Locker DVR replacement by Kongu CCTV');
  await page.getByTestId('maintenance-submit').click();
  await expect(page).toHaveURL(/\/admin\/maintenance$/);
  const row = page.getByRole('row', { name: /Locker DVR replacement/ });
  await expect(row).toContainText('Upcoming');
  await row.getByRole('button', { name: 'Cancel window' }).click();
  await page.getByTestId('maintenance-end-confirm').click();
  await expect(row).toContainText('Cancelled');
});

const AXE = readFileSync(join(process.cwd(), 'node_modules', 'axe-core', 'axe.min.js'), 'utf8');
const AXE_PAGES = ['/admin', '/admin/tenants', '/admin/ai', '/admin/ai/cost', '/admin/flags', '/admin/emergency', '/admin/incidents', '/admin/health', '/admin/stream-fleet', '/admin/support', '/admin/audit', '/admin/retention', '/admin/maintenance', '/admin/operator-console', '/admin/crime-network'];

for (const theme of ['dark', 'light'] as const) {
  test.describe(`super-admin accessibility (${theme})`, () => {
    test.use({ bypassCSP: true });
    test(`axe finds no serious or critical violations (${theme})`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.addInitScript((t) => window.localStorage.setItem('theme', t), theme);
      await login(page, USERS.admin, /\/admin/);
      const found: string[] = [];
      for (const path of AXE_PAGES) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle');
        await page.evaluate(AXE);
        const v: string[] = await page.evaluate(async () => {
          // @ts-expect-error -- injected global
          const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } });
          return r.violations
            .filter((x: { impact: string }) => x.impact === 'serious' || x.impact === 'critical')
            .map((x: { id: string; nodes: { target: string[] }[] }) => `${x.id}: ${x.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
        });
        found.push(...v.map((x) => `${path} ${x}`));
      }
      expect(found).toEqual([]);
    });
  });
}

const MOBILE_PAGES = ['/admin', '/admin/tenants', '/admin/ai', '/admin/flags', '/admin/emergency', '/admin/support', '/admin/maintenance', '/admin/operator-console', '/admin/crime-network', '/admin/health'];
const noOverflow = async (page: import('@playwright/test').Page) => {
  for (const path of MOBILE_PAGES) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
};

test.describe('@mobile super-admin at 360px', () => {
  test('@mobile admin screens have no horizontal page scroll', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.admin, /\/admin/);
    await noOverflow(page);
  });

  test('@mobile Tamil admin screens do not overflow', async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 740 });
    await login(page, USERS.admin, /\/admin/);
    await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: page.url() }]);
    await page.goto('/admin');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ta');
    await noOverflow(page);
  });
});
