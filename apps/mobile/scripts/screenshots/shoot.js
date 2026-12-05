const { chromium } = require('/opt/node-tools/node_modules/playwright');
const OUT = process.env.OUT || '/home/user/watchman/docs/ui-rebuild/mobile';
const BASE = 'http://localhost:8089';
// Filter: literal substrings of the shot file name, separated by "|" or "," (e.g. "01-home|02-alerts").
const only = process.argv[2] ? process.argv[2].split(/[|,]/).filter(Boolean) : null;
const uid = (g, n) => `0193a${String(g).padStart(3, '0')}-0000-7000-8000-${String(n).padStart(12, '0')}`;
const SITE = '0193a000-0000-7000-8000-0000000000a1';
const KSITE = '0193a000-0000-7000-8000-0000000000b1';
// [file, as, path, {theme, lang, demo, wait, action}]
const D = { theme: 'dark', lang: 'en' };
const L = { theme: 'light', lang: 'en' };
const TA = { theme: 'dark', lang: 'ta' };
const TAL = { theme: 'light', lang: 'ta' };
const shots = [
  ['01-home-dark', 'owner', '/home', D],
  ['02-alerts-dark', 'owner', '/alerts', D],
  ['03-alert-detail-dark', 'owner', `/alerts/${uid(1, 1)}`, D],
  ['04-alert-actions-sheet-dark', 'owner', '/alerts', { ...D, action: async (p) => { await p.locator(`[data-testid="alert-${uid(1, 1)}"] [role="button"]`).first().click({ button: 'left', delay: 900 }); } }],
  ['05-live-wall-dark', 'owner', '/live', D],
  ['06-camera-live-dark', 'owner', `/camera/${uid(5, 1)}`, D],
  ['07-playback-dark', 'owner', '/playback', D],
  ['08-clip-dark', 'owner', `/clip/${uid(7, 1)}`, D],
  ['09-incident-dark', 'owner', `/incident/${uid(8, 1)}`, D],
  ['10-sos-dark', 'owner', '/sos', D],
  ['11-emergency-controls-dark', 'owner', '/emergency', D],
  ['12-arm-dark', 'owner', '/arm', D],
  ['13-search-dark', 'owner', '/search', D],
  ['14-site-dark', 'owner', `/site/${SITE}`, D],
  ['15-recorder-dark', 'owner', `/recorder/${uid(6, 1)}`, D],
  ['16-reports-dark', 'owner', '/reports', D],
  ['17-more-dark', 'owner', '/more', D],
  ['18-evidence-new-dark', 'owner', '/evidence/new', D],
  ['19-assistant-dark', 'owner', '/assistant', D],
  ['21-state-maintenance-dark', 'owner', '/home', { ...D, demo: 'maintenance' }],
  ['22-state-emergency-dark', 'owner', '/home', { ...D, demo: 'emergency' }],
  ['23-state-error-retry-dark', 'owner', '/alerts', { ...D, demo: 'failLists', wait: 9000 }],
  ['24-state-empty-dark', 'owner', '/alerts', { ...D, demo: 'empty' }],
  ['25-state-loading-dark', 'owner', '/home', { ...D, demo: 'slow', wait: 3600 }],
  ['26-state-stale-readonly-dark', 'owner', '/home', { ...D, demo: 'stale,readOnly' }],
  ['27-home-light', 'owner', '/home', L],
  ['28-alert-detail-light', 'owner', `/alerts/${uid(1, 1)}`, L],
  ['29-live-wall-light', 'owner', '/live', L],
  ['30-settings-appearance-light', 'owner', '/settings/appearance', L],
  ['31-home-tamil-dark', 'owner', '/home', TA],
  ['32-alerts-tamil-dark', 'owner', '/alerts', TA],
  ['33-alert-detail-tamil-light', 'owner', `/alerts/${uid(1, 1)}`, TAL],
  ['34-sos-tamil-dark', 'owner', '/sos', TA],
  ['20-state-offline-queued-dark', 'owner', '/alerts', { ...D, demo: 'offline', action: async (p) => { await p.locator(`[data-testid="alert-${uid(1, 2)}"] [role="button"]`).first().click({ delay: 900 }); await p.waitForTimeout(600); await p.locator('[data-testid="sheet-ack"]').click(); } }],
  ['35-home-kaveri-dark', 'kaveri', '/home', D],
  ['36-site-kaveri-light', 'kaveri', `/site/${KSITE}`, L],
  ['37-home-viewer-permission-dark', 'viewer', '/emergency', D],
  ['40-tech-jobs-dark', 'technician', '/jobs', D],
  ['41-tech-jobs-map-dark', 'technician', '/jobs', { ...D, action: async (p) => { await p.getByText('Map', { exact: true }).click(); } }],
  ['42-tech-job-detail-dark', 'technician', '/job/job-1', D],
  ['43-tech-survey-dark', 'technician', '/survey/job-2', D],
  ['44-tech-commission-camera-dark', 'technician', '/commission/job-1', { ...D, action: async (p) => { await p.locator('[data-testid^="commission-"]').first().click(); await p.waitForTimeout(3000); } }],
  ['45-tech-signature-light', 'technician', '/signature/job-1', L],
  ['46-tech-sync-dark', 'technician', '/sync', D],
  ['47-tech-jobs-tamil-light', 'technician', '/jobs', TAL],
  ['48-tech-install-checklist-dark', 'technician', '/install/job-1', { ...D, action: async (p) => { for (const k of ['mount', 'cable', 'power']) await p.getByTestId(`check-${k}`).click(); } }],
  ['50-onboarding-dark', 'owner&onboarding=1', '/onboarding', D],
  ['51-sign-in-dark', null, '/sign-in', D],
  ['52-sign-in-tamil-light', null, '/sign-in', TAL],
];
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome' });
  const ctxs = {};
  const ctxFor = async (as) => {
    if (ctxs[as]) return ctxs[as];
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    const p = await ctx.newPage();
    p.on('pageerror', (e) => p._errs && p._errs.push(e.message.slice(0, 160)));
    if (as && !as.startsWith('anon')) {
      await p.goto(`${BASE}/?as=${as}&theme=dark&lang=en`);
      await p.waitForTimeout(6000);
    }
    return (ctxs[as] = p);
  };
  for (const [file, as, path, o] of shots) {
    if (only && !only.some((s) => file.includes(s))) continue;
    const p = await ctxFor(as ?? 'anon-' + file);
    const errs = (p._errs = []);
    const q = new URLSearchParams({ theme: o.theme, lang: o.lang, motion: 'reduce', ...(o.demo ? { demo: o.demo } : {}) });
    await p.goto(`${BASE}${path}?${q}`);
    await p.waitForTimeout(o.wait ?? 4500);
    try { if (o.action) { await o.action(p); await p.waitForTimeout(1500); } } catch (e) { errs.push('action: ' + e.message.split('\n')[0]); }
    await p.screenshot({ path: `${OUT}/${file}.png` });
    console.log(file, p.url().replace(BASE, ''), errs.join(' | '));
  }
  await b.close();
})();
