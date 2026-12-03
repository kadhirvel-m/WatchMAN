import { expect, test } from '@playwright/test';
import { login, resetMock, USERS } from './helpers';

test.beforeEach(async ({ page }) => {
  await resetMock(page);
  await login(page, USERS.manager);
});

test('acknowledge an alert from the inbox detail and create a sealed evidence pack', async ({ page }) => {
  await page.goto('/alerts');
  const rows = page.getByTestId('alert-row');
  await expect(rows).toHaveCount(5);
  const title = (await rows.first().getByRole('link').textContent())!;
  await rows.first().getByRole('link').click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  // mock mode has no object storage: a clearly labelled simulated scene stands in for the clip
  await expect(page.getByTestId('demo-footage')).toBeVisible();

  await page.getByRole('textbox', { name: 'Note (optional)' }).fill('Checked on CCTV, staff returned');
  await page.getByTestId('ack-button').click();
  await expect(page.getByText('Alert acknowledged.')).toBeVisible();
  // the response is sent when the 5-second undo window closes
  await expect(page.getByText(/marked “OK, seen” via Web/)).toBeVisible({ timeout: 15_000 });

  await page.getByTestId('evidence-pack').click();
  await expect(page.getByText(/Evidence pack ready \(SHA-256/)).toBeVisible();
  await expect(page.getByTestId('evidence-sha')).toHaveText(/^[0-9a-f]{64}$/);
  await expect(page.getByTestId('evidence-verified')).toContainText('sealed and verified');

  await page.getByRole('link', { name: 'Back to alerts' }).click();
  await expect(page.getByTestId('alert-row')).toHaveCount(4);
});

test('mark a false alarm directly from the list', async ({ page }) => {
  await page.goto('/alerts');
  await page.getByTestId('alert-row').first().getByRole('button', { name: 'False alarm' }).click();
  await expect(page.getByText(/Marked as false alarm/)).toBeVisible();
  await expect(page.getByTestId('alert-row')).toHaveCount(4);
});

test('V10: an alert without a clip falls back to the signed snapshot with a notice', async ({ page }) => {
  await page.goto('/alerts/00000000-0000-4000-8008-000000000004');
  await expect(page.getByText(/The video clip is not available/)).toBeVisible();
  await expect(page.getByTestId('alert-snapshot')).toBeVisible();
});
