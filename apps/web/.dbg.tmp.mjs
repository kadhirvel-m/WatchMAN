import { chromium } from '@playwright/test';
const BASE = process.env.BASE ?? 'http://127.0.0.1:3200';
const browser = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1243/chrome-linux64/chrome' });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, timezoneId: 'Asia/Kolkata', locale: process.env.LOC || undefined });
const page = await ctx.newPage();
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('[' + m.type() + ']', m.text().slice(0, 1800)); });
page.on('pageerror', (e) => console.log('[pageerror]', String(e).slice(0, 600)));
await page.goto(`${BASE}/login`, { timeout: 120000 }); console.log('login loaded'); await page.waitForTimeout(1500);
await page.getByRole('textbox', { name: 'Email' }).fill('owner@lakshmijewellers.in');
await page.getByRole('textbox', { name: 'Password' }).fill('WatchMAN@demo1');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.waitForURL(/\/(mfa|dashboard)/, { timeout: 120000 });
await page.getByRole('textbox', { name: 'Authentication code' }).fill('123456');
await page.getByRole('button', { name: 'Verify' }).click();
await page.waitForURL(/\/dashboard/, { timeout: 120000 }); console.log('dashboard');
await page.waitForTimeout(5000);
for (const p of process.argv.slice(2)) { console.log('--', p); await page.goto(BASE + p, { timeout: 120000 }); await page.waitForTimeout(5000); }
await browser.close();
