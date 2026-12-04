import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { login, USERS } from './helpers';

test('chain', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, USERS.owner);
  const out: string[] = [];
  for (const [path, sel] of [['/roles', 'table'], ['/sso', 'code']] as const) {
    await page.goto(path);
    await page.getByRole('heading', { level: 1 }).waitFor();
    await page.waitForLoadState('networkidle');
    out.push(path, ...(await page.evaluate((s) => {
      const rows: string[] = [`scrollW=${document.documentElement.scrollWidth}`];
      for (const e of Array.from(document.querySelectorAll('body *'))) {
        const r = e.getBoundingClientRect();
        if (r.right > 361 && r.width > 0) { let p = e.parentElement; let clipped = false; while (p) { const o = getComputedStyle(p).overflowX; if (o !== 'visible') { clipped = true; break; } p = p.parentElement; } if (!clipped) rows.push(`OUT ${e.tagName} ${Math.round(r.left)}-${Math.round(r.right)} ${getComputedStyle(e).position} ${(e.getAttribute('class') ?? '').slice(0, 60)} "${(e.textContent ?? '').slice(0, 30)}"`); }
      }
      let el: Element | null = document.querySelector(s);
      while (el && el !== document.body) {
        const cs = getComputedStyle(el);
        rows.push(`${el.tagName} w=${Math.round(el.getBoundingClientRect().width)} d=${cs.display} minw=${cs.minWidth} ov=${cs.overflowX} cls=${(el.getAttribute('class') ?? '').slice(0, 70)}`);
        el = el.parentElement;
      }
      return rows;
    }, sel)));
  }
  writeFileSync('/tmp/claude-0/-home-user-watchman/49d9aa32-674f-5ff8-8c53-b3b7e82e0657/scratchpad/chain.txt', out.join('\n'));
});
