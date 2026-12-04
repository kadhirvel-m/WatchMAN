import { expect, test } from '@playwright/test';
import { login, resetMock, USERS } from './helpers';

test.beforeEach(async ({ page }) => {
  await resetMock(page);
  await login(page, USERS.owner);
});

test('emergency mute needs confirmation + reason, auto-expires and can be cleared', async ({ page }) => {
  await page.goto('/emergency');
  await expect(page.getByText('No emergency controls active')).toBeVisible();
  await page.getByTestId('emergency-mute').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Mute alerts' }).click();
  await expect(dialog.getByText('Give a reason of at least 5 characters.')).toBeVisible();
  await dialog.getByRole('textbox', { name: /Reason/ }).fill('Diwali stock-taking, staff on premises');
  await dialog.getByRole('combobox', { name: /Automatically ends after/ }).selectOption('60');
  await dialog.getByRole('button', { name: 'Mute alerts' }).click();
  await expect(page.getByText('Mute alerts is active.')).toBeVisible();
  await expect(page.getByTestId('active-emergencies')).toContainText('Diwali stock-taking');
  await expect(page.getByTestId('emergency-banner')).toContainText('1 emergency control active');

  // audited
  await page.goto('/audit');
  await expect(page.getByRole('cell', { name: 'emergency.mute', exact: true })).toBeVisible();

  await page.goto('/emergency');
  await page.getByRole('button', { name: 'End now' }).click();
  await page.getByRole('alertdialog').getByRole('textbox', { name: /Reason/ }).fill('Stock-taking finished');
  await page.getByRole('alertdialog').getByRole('button', { name: 'End now' }).click();
  await expect(page.getByText('No emergency controls active')).toBeVisible();
});

test('panic requires typing PANIC', async ({ page }) => {
  await page.goto('/emergency');
  await expect(page.getByText('No emergency controls active')).toBeVisible();
  const dialog = page.getByRole('alertdialog');
  // A click that lands before hydration is dropped; retry until the dialog opens.
  await expect(async () => {
    await page.getByTestId('emergency-panic').click();
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass();
  await dialog.getByRole('textbox', { name: /Reason/ }).fill('Armed robbery at counter 2');
  await dialog.getByRole('textbox', { name: /Type PANIC to confirm/ }).fill('panik');
  await dialog.getByRole('button', { name: 'Trigger panic' }).click();
  await expect(dialog.getByText('The confirmation text does not match.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('No emergency controls active')).toBeVisible();
});
