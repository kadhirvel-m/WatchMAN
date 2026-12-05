import { expect, test, type Page } from '@playwright/test';

export const PASSWORD = 'WatchMAN@demo1';
export const OTP = '123456';
export const USERS = {
  admin: 'admin@watchman.in',
  support: 'support@watchman.in',
  owner: 'owner@lakshmijewellers.in',
  manager: 'manager@lakshmijewellers.in',
  viewer: 'viewer@lakshmijewellers.in',
  dealer: 'dealer@securetech.in',
  tech: 'tech@watchman.in',
} as const;

export async function resetMock(page: Page) {
  const res = await page.request.post('/api/mock/reset');
  expect(res.status()).toBe(204);
}

/** Password login; completes TOTP MFA when the role requires it (P07). */
export async function login(page: Page, email: string, landing: RegExp = /\/(dashboard|admin|dealer|tech)/) {
  await page.goto('/login');
  await page.getByRole('textbox', { name: 'Email' }).fill(email);
  await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(mfa|dashboard|admin|dealer|tech)/);
  if (page.url().includes('/mfa')) {
    await page.getByRole('textbox', { name: 'Authentication code' }).fill(OTP);
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await page.waitForURL(landing);
}

/** Base URL of the app under test (the project's baseURL: E2E_BASE_URL or http://127.0.0.1:${E2E_PORT}). */
export function baseUrl(): string {
  return String(test.info().project.use.baseURL ?? process.env.E2E_BASE_URL ?? `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`);
}
