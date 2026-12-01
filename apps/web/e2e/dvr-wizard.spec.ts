import { expect, test } from '@playwright/test';
import { login, resetMock, USERS } from './helpers';

test.beforeEach(async ({ page }) => {
  await resetMock(page);
  await login(page, USERS.owner);
});

test('add DVR wizard: vendor → address → credentials → test → discover → name', async ({ page }) => {
  await page.goto('/cameras');
  await page.getByRole('link', { name: 'Add DVR' }).click();
  await expect(page.getByRole('heading', { name: 'Add a DVR / NVR' })).toBeVisible();

  await page.getByRole('radio', { name: 'Dahua' }).check();
  await page.getByRole('button', { name: 'Next' }).click();

  await page.getByRole('combobox', { name: 'Site' }).selectOption({ label: 'Mylapore Branch' });
  await page.getByRole('textbox', { name: 'Address' }).fill('10.8.0.44');
  await page.getByRole('button', { name: 'Next' }).click();

  await page.getByLabel('DVR username').fill('wmviewer');
  await page.getByLabel('DVR password').fill('S3cure-Pass');
  await page.getByRole('button', { name: 'Next' }).click();

  await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled();
  await page.getByTestId('test-connection').click();
  await expect(page.getByTestId('test-ok')).toContainText('Connected to');
  await page.getByRole('button', { name: 'Next' }).click();

  await page.getByTestId('discover').click();
  const names = page.getByRole('textbox', { name: 'Camera name' });
  await expect(names).toHaveCount(4);
  await names.nth(0).fill('Front door');
  await names.nth(1).fill('Gold counter');
  await page.getByRole('checkbox', { name: 'Include channel 3' }).uncheck();
  await page.getByRole('checkbox', { name: 'Include channel 4' }).uncheck();
  await page.getByTestId('create-cameras').click();

  await expect(page.getByRole('status').filter({ hasText: 'cameras added' })).toHaveText('2 cameras added');
  await page.getByRole('link', { name: 'View cameras' }).click();
  await expect(page.getByTestId('camera-grid')).toContainText('Gold counter');
});
