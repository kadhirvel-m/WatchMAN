import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { login, resetMock, USERS } from './helpers';

// TEMPORARY: screenshot capture for docs/ui-rebuild/screens/dealer-tech (not committed).
const OUT = join(process.cwd(), '..', '..', 'docs', 'ui-rebuild', 'screens', 'dealer-tech');
const BASE = `http://127.0.0.1:${process.env.E2E_PORT ?? 3100}`;
const JOB_INSTALL = '00000000-0000-4000-8603-000000000001';
const JOB_RECORDER = '00000000-0000-4000-8603-000000000002';
const LAKSHMI = '00000000-0000-4000-8001-000000000001';
const LEAD = '00000000-0000-4000-8044-000000000001';

type Shot = { n: string; who: 'dealer' | 'tech'; path: string; slug: string; key?: boolean };
const SHOTS: Shot[] = [
  { n: '01', who: 'dealer', path: '/dealer', slug: 'dealer-overview', key: true },
  { n: '02', who: 'dealer', path: '/dealer/customers', slug: 'dealer-customers' },
  { n: '03', who: 'dealer', path: `/dealer/customers/${LAKSHMI}`, slug: 'dealer-customer-detail', key: true },
  { n: '04', who: 'dealer', path: '/dealer/leads', slug: 'dealer-leads', key: true },
  { n: '05', who: 'dealer', path: '/dealer/leads/new', slug: 'dealer-lead-new' },
  { n: '06', who: 'dealer', path: `/dealer/leads/${LEAD}`, slug: 'dealer-lead-detail' },
  { n: '07', who: 'dealer', path: '/dealer/onboard', slug: 'dealer-onboard' },
  { n: '08', who: 'dealer', path: '/dealer/commissions', slug: 'dealer-commissions' },
  { n: '09', who: 'dealer', path: '/dealer/payouts', slug: 'dealer-payouts' },
  { n: '10', who: 'dealer', path: '/dealer/devices', slug: 'dealer-devices' },
  { n: '11', who: 'dealer', path: '/dealer/support', slug: 'dealer-support' },
  { n: '12', who: 'dealer', path: '/dealer/training', slug: 'dealer-training' },
  { n: '13', who: 'dealer', path: '/dealer/profile', slug: 'dealer-profile' },
  { n: '14', who: 'tech', path: '/tech', slug: 'tech-jobs', key: true },
  { n: '15', who: 'tech', path: `/tech/jobs/${JOB_RECORDER}`, slug: 'tech-job-detail' },
  { n: '16', who: 'tech', path: `/tech/surveys/${JOB_INSTALL}`, slug: 'tech-site-survey' },
  { n: '17', who: 'tech', path: `/tech/jobs/${JOB_INSTALL}/checklist`, slug: 'tech-install-checklist', key: true },
  { n: '18', who: 'tech', path: `/tech/jobs/${JOB_RECORDER}/commissioning`, slug: 'tech-commissioning', key: true },
  { n: '19', who: 'tech', path: '/tech/offline', slug: 'tech-offline-queue' },
  { n: '20', who: 'tech', path: '/tech/parts', slug: 'tech-parts' },
  { n: '21', who: 'tech', path: '/tech/profile', slug: 'tech-profile' },
  { n: '22', who: 'tech', path: `/tech/jobs/${JOB_RECORDER}/placement`, slug: 'tech-placement' },
];
const ONLY = process.env.DT_ONLY?.split(',');

async function capture(page: Page, s: Shot, variant: string) {
  await page.goto(s.path);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(700);
  await page.screenshot({ path: join(OUT, `${s.n}-${s.slug}-${variant}.png`), fullPage: true, animations: 'disabled' });
}

mkdirSync(OUT, { recursive: true });

for (const variant of ['dark', 'light', 'tamil-dark', 'mobile-dark'] as const) {
  test.describe(`shots ${variant}`, () => {
    const mobile = variant === 'mobile-dark';
    test.use({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: 2 });
    for (const who of ['dealer', 'tech'] as const) {
      test(`${variant} ${who}`, async ({ page, context }) => {
        test.setTimeout(300_000);
        const list = SHOTS.filter((s) => s.who === who && (variant === 'dark' || s.key) && (!ONLY || ONLY.includes(s.n)));
        if (!list.length) return;
        await resetMock(page);
        await page.addInitScript((t) => window.localStorage.setItem('theme', t), variant === 'light' ? 'light' : 'dark');
        await login(page, USERS[who], /\/(dealer|tech)/);
        if (variant === 'tamil-dark') await context.addCookies([{ name: 'NEXT_LOCALE', value: 'ta', url: BASE }]);
        for (const s of list) await capture(page, s, variant);
      });
    }
  });
}
