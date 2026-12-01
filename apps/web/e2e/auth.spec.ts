import { expect, test } from '@playwright/test';
import { login, resetMock, USERS, PASSWORD } from './helpers';

test.beforeEach(async ({ page }) => resetMock(page));

test('unauthenticated users are redirected to login with a safe next param', async ({ page }) => {
  await page.goto('/alerts');
  await expect(page).toHaveURL(/\/login\?next=%2Falerts/);
  await expect(page.getByRole('heading', { name: 'Sign in to WatchMAN' })).toBeVisible();
});

test('P07: owner login requires TOTP MFA before reaching the dashboard', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(USERS.owner);
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/mfa/);
  // MFA cannot be skipped by navigating directly
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/mfa/);
  await page.getByRole('textbox', { name: 'Authentication code' }).fill('000000');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByText(/That code is not correct/)).toBeVisible();
  await page.getByRole('textbox', { name: 'Authentication code' }).fill('123456');
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
  await expect(page.getByRole('heading', { name: 'Live dashboard' })).toBeVisible();
});

test('wrong password shows a generic error and validation runs client-side', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Enter a valid email address.')).toBeVisible();
  await page.getByRole('textbox', { name: 'Email' }).fill(USERS.owner);
  await page.getByRole('textbox', { name: 'Password' }).fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Those details don’t match our records.')).toBeVisible();
});

test('phone OTP login works for a site manager (no MFA role)', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('tab', { name: 'Mobile OTP' }).click();
  await page.getByRole('textbox', { name: 'Mobile number' }).fill('98765 43211');
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByRole('textbox', { name: '6-digit code' }).fill('123456');
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard/);
});

test('server-side guard: a viewer is blocked from users & roles even by direct URL', async ({ page }) => {
  await login(page, USERS.viewer);
  await expect(page.getByRole('link', { name: 'Users & roles' })).toHaveCount(0);
  await page.goto('/users');
  await expect(page).toHaveURL(/\/forbidden/);
  await expect(page.getByRole('heading', { name: 'You don’t have permission to do this.' })).toBeVisible();
});

test('sign out ends the session', async ({ page }) => {
  await login(page, USERS.manager);
  await page.getByTestId('account-menu').click();
  await page.getByTestId('sign-out').click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto('/dashboard');
  await expect(page).toHaveURL(/\/login/);
});

test('portals: dealer and technician land on their own portals', async ({ page }) => {
  await login(page, USERS.dealer, /\/dealer/);
  await expect(page.getByRole('heading', { name: 'My customers' })).toBeVisible();
  await page.context().clearCookies();
  await login(page, USERS.tech, /\/tech/);
  await expect(page.getByRole('heading', { name: 'Site surveys' })).toBeVisible();
});
