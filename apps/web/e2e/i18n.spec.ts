import { expect, test } from '@playwright/test';
import { login, resetMock, USERS } from './helpers';

test.beforeEach(async ({ page }) => resetMock(page));

test('Tamil toggle translates the login page and the app, and persists', async ({ page }) => {
  await page.goto('/login');
  await page.getByTestId('locale-toggle').click();
  await expect(page.getByRole('heading', { name: 'WatchMAN-ல் உள்நுழைக' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ta');

  await page.getByRole('textbox', { name: 'மின்னஞ்சல்' }).fill(USERS.manager);
  await page.getByRole('textbox', { name: 'கடவுச்சொல்' }).fill('WatchMAN@demo1');
  await page.getByRole('button', { name: 'உள்நுழை' }).click();
  await page.waitForURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: 'நேரலை டாஷ்போர்டு' })).toBeVisible();
  await expect(page.getByRole('navigation').getByRole('link', { name: 'எச்சரிக்கைகள்', exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'நேரலை டாஷ்போர்டு' })).toBeVisible();

  await page.getByTestId('locale-toggle').click();
  await expect(page.getByRole('heading', { name: 'Live dashboard' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test('dark is the default theme; light can be selected and persists', async ({ page }) => {
  await login(page, USERS.manager);
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.getByRole('button', { name: 'Colour theme' }).click();
  await page.getByRole('menuitemradio', { name: 'Light' }).click();
  await expect(page.locator('html')).toHaveClass(/light/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/light/);
  await page.getByRole('button', { name: 'Colour theme' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
});
