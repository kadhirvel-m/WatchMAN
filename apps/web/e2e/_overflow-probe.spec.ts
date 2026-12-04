import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { login, USERS } from './helpers';

const PATHS = ['/users', '/users/invite', '/roles', '/roles/new', '/staff', '/staff/new', '/billing', '/billing/invoices', '/billing/payments', '/billing/plan', '/billing/retention', '/privacy', '/privacy/new', '/privacy/signage', '/privacy/register', '/legal-holds', '/audit', '/support', '/support/new', '/sso'];
const _ALL = ['/users', '/users/invite', '/roles', '/roles/new', '/staff', '/staff/new', '/billing', '/billing/invoices', '/billing/payments', '/billing/plan', '/billing/retention', '/privacy', '/privacy/new', '/privacy/signage', '/privacy/register', '/legal-holds', '/audit', '/support', '/support/new', '/sso'];

test('probe overflow', async ({ page, context }) => {
  test.setTimeout(300_000);
  const out: string[] = [];
  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, USERS.owner);
  for (const loc of ['en', 'ta']) {
    await context.addCookies([{ name: 'NEXT_LOCALE', value: loc, url: 'http://127.0.0.1:3104' }]);
    for (const p of PATHS) {
      await page.goto(p);
      await page.getByRole('heading', { level: 1 }).waitFor();
      await page.waitForLoadState('networkidle');
      const res = await page.evaluate(() => {
        const w = document.documentElement.clientWidth;
        const over = document.documentElement.scrollWidth - w;
        const bad: string[] = [];
        if (over > 0) {
          for (const el of Array.from(document.querySelectorAll('body *'))) {
            const r = el.getBoundingClientRect();
            if (r.right > w + 1 && r.width > 0) {
              const kids = Array.from(el.children).some((k) => k.getBoundingClientRect().right > w + 1);
              if (!kids) bad.push(`${el.tagName.toLowerCase()}.${(el.getAttribute('class') ?? '').slice(0, 80)} [${Math.round(r.right)}] "${(el.textContent ?? '').slice(0, 40)}"`);
            }
          }
        }
        return { over, bad: bad.slice(0, 8) };
      });
      if (res.over > 0) out.push(`${loc} ${p} +${res.over}\n  ${res.bad.join('\n  ')}`);
    }
  }
  writeFileSync('/tmp/claude-0/-home-user-watchman/49d9aa32-674f-5ff8-8c53-b3b7e82e0657/scratchpad/overflow.txt', out.join('\n') || 'none');
});
