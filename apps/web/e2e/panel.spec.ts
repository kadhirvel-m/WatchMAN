import { expect, test } from '@playwright/test';
import { login, resetMock, USERS } from './helpers';

// Features restored once the gateway exposed them (contract v1.2 §4.5).
test.beforeEach(async ({ page }) => resetMock(page));

test('owner downloads a GST invoice PDF, restores assistant history and reconnects a camera', async ({ page }) => {
  await login(page, USERS.owner);
  await page.goto('/billing');
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('invoice-pdf').first().click()]);
  expect(download.suggestedFilename()).toMatch(/^invoice-WM-2026-27-.*\.pdf$/);

  await page.goto('/assistant');
  await expect(page.getByText(/612 visitors yesterday/)).toBeVisible();
  await page.getByRole('textbox', { name: /question/i }).fill('Which cameras are offline?');
  await page.getByRole('button', { name: /send/i }).click();
  await expect(page.getByText(/Two cameras need attention/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/Two cameras need attention/)).toBeVisible();

  await page.goto('/cameras');
  await page.getByRole('link', { name: 'Main entrance' }).first().click();
  await page.getByTestId('camera-reconnect').click();
  await expect(page.getByText(/Reconnect requested/)).toBeVisible();
  await page.getByTestId('camera-reconnect').click();
  await expect(page.getByText('Too many attempts. Please wait a moment and retry.')).toBeVisible();
});

test('dealer tracks a sales lead', async ({ page }) => {
  await login(page, USERS.dealer, /\/dealer/);
  await page.getByRole('link', { name: 'Leads' }).click();
  await expect(page.getByRole('heading', { name: 'Sales leads' })).toBeVisible();
  await expect(page.getByTestId('lead-row').first()).toBeVisible();
  await page.getByTestId('lead-add').click();
  await page.getByRole('textbox', { name: /Business/ }).fill('Kovai Gold Palace');
  await page.getByRole('textbox', { name: /Owner mobile/ }).fill('98765 22222');
  await page.getByTestId('lead-save').click();
  await expect(page.getByText('Lead Kovai Gold Palace added.')).toBeVisible();
  const row = page.getByTestId('lead-row').filter({ hasText: 'Kovai Gold Palace' });
  await row.getByRole('combobox').selectOption('proposal');
  await expect(page.getByText('Lead updated.')).toBeVisible();
});

test('super admin tests a provider, sees GPU capacity, records a payment and suspends a tenant', async ({ page }) => {
  await login(page, USERS.admin, /\/admin/);
  await page.goto('/admin/ai');
  await page.getByTestId('provider-test').click();
  await expect(page.getByTestId('provider-test-result')).toContainText('answered in 142 ms');

  await page.goto('/admin/health');
  const capacity = page.getByTestId('capacity');
  await expect(capacity.getByText('91.2%')).toBeVisible();
  await expect(capacity.getByText('Dead-letter queue: 2 messages.')).toBeVisible();

  await page.goto('/admin/invoices');
  await page.getByTestId('record-payment').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: /Reference/ }).fill('UTR 778899');
  await dialog.getByTestId('record-payment-save').click();
  await expect(page.getByText(/Payment recorded for/)).toBeVisible();

  await page.goto('/admin/tenants');
  await page.getByRole('button', { name: 'Change status of Sri Murugan Gold House' }).click();
  await page.getByRole('dialog').getByRole('textbox', { name: /Reason/ }).fill('Chargeback dispute CB-12');
  await page.getByTestId('tenant-status-save').click();
  await expect(page.getByText(/Sri Murugan Gold House is now Paused/)).toBeVisible();
  await expect(page.getByText('Manual: Chargeback dispute CB-12')).toBeVisible();
});

test('dealer leads page fits a 360 px screen @mobile', async ({ page }) => {
  await login(page, USERS.dealer, /\/dealer/);
  await page.goto('/dealer/leads');
  await expect(page.getByRole('heading', { name: 'Sales leads' })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
