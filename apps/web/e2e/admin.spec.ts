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
