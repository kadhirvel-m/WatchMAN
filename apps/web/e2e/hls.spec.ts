import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type Response } from '@playwright/test';
import { USERS, login, resetMock } from './helpers';

/**
 * HLS in Chromium (no native HLS): the live view must play an .m3u8 through hls.js (MSE → blob: src), drop to
 * the snapshot when the stream cannot be played, and pages without video must not download the hls.js chunk.
 *
 * Mock live sessions point at *.mock.watchman.in (never playable), so this spec rewrites the session URL to a
 * fake media origin served from e2e/fixtures/hls (a 4 s H.264 test pattern made with ffmpeg). The fake origin is
 * not in WM_MEDIA_ORIGINS for the e2e server, so CSP is bypassed here; the policy itself is unit-tested
 * (src/lib/security/csp.test.ts).
 */
const MEDIA = 'https://media.e2e.watchman.test';
const FIXTURES = join(__dirname, 'fixtures', 'hls');

test.use({ bypassCSP: true });
test.beforeEach(async ({ page }) => resetMock(page));

async function serveMedia(page: Page, { brokenPlaylist = false } = {}) {
  const hits: string[] = [];
  await page.route(`${MEDIA}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').pop() ?? '';
    hits.push(name);
    if (name.endsWith('.m3u8')) {
      return route.fulfill({ status: 200, contentType: 'application/vnd.apple.mpegurl', body: brokenPlaylist ? 'not a playlist' : readFileSync(join(FIXTURES, 'index.m3u8'), 'utf8'), headers: { 'access-control-allow-origin': '*' } });
    }
    if (/^seg\d+\.m2ts$/.test(name)) return route.fulfill({ status: 200, contentType: 'video/mp2t', body: readFileSync(join(FIXTURES, name)), headers: { 'access-control-allow-origin': '*' } });
    return route.fulfill({ status: 404 });
  });
  // Point the gateway's live session at the fake media origin (HLS mode).
  await page.route('**/api/v1/cameras/*/live-sessions', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const res = await route.fetch();
    const body = await res.json();
    if (body.mode !== 'snapshot') Object.assign(body, { mode: 'hls', url: `${MEDIA}/live/${body.session_id}/index.m3u8?token=e2e` });
    return route.fulfill({ response: res, json: body });
  });
  return hits;
}

async function onlineCamera(page: Page): Promise<string> {
  // Same-origin fetch from the page (the BFF checks the browser's Origin / Sec-Fetch headers).
  const json = await page.evaluate(async () => (await fetch('/api/v1/cameras?limit=200', { headers: { Accept: 'application/json' } })).json());
  const list: { id: string; status: string }[] = Array.isArray(json) ? json : (json.items ?? json.data ?? []);
  const cam = list.find((c) => c.status === 'online');
  expect(cam, 'an online demo camera').toBeTruthy();
  return cam!.id;
}

/** Collects JS chunk bodies so a test can tell whether the hls.js library was downloaded. */
function trackScripts(page: Page) {
  const bodies: Promise<string>[] = [];
  page.on('response', (r: Response) => {
    if (r.request().resourceType() === 'script' && r.ok()) bodies.push(r.text().catch(() => ''));
  });
  // "manifestParsingError" is an hls.js ErrorDetails value: present in the library chunk, nowhere in app code.
  return async () => (await Promise.all(bodies)).some((b) => b.includes('manifestParsingError'));
}

test('live view plays HLS through hls.js in Chromium, lazily loaded', async ({ page }) => {
  const loadedHls = trackScripts(page);
  const hits = await serveMedia(page);
  await login(page, USERS.owner);
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await loadedHls(), 'the dashboard must not download hls.js').toBe(false);

  await page.goto(`/live/${await onlineCamera(page)}`);
  const video = page.getByTestId('video-player').locator('video');
  await expect(video).toBeVisible();
  // MSE playback: hls.js attaches a MediaSource object URL, then decodes the fixture segments.
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.src.startsWith('blob:'))).toBe(true);
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState), { timeout: 15_000 }).toBeGreaterThanOrEqual(2);
  expect(hits).toContain('index.m3u8');
  expect(hits).toContain('seg0.m2ts');
  expect(await loadedHls(), 'hls.js is loaded once a stream is shown').toBe(true);

  // Leaving the page tears the player down (no more segment requests).
  await page.goto('/dashboard');
  const after = hits.length;
  await page.waitForTimeout(1_500);
  expect(hits.length).toBe(after);
});

test('an unplayable stream falls back to the snapshot', async ({ page }) => {
  const hits = await serveMedia(page, { brokenPlaylist: true });
  await login(page, USERS.owner);
  await page.goto(`/live/${await onlineCamera(page)}`);
  const player = page.getByTestId('video-player');
  await expect(player).toBeVisible();
  // hls.js reports a fatal manifest error; after the reload budget the player shows the latest still instead.
  await expect(player.locator('video')).toHaveCount(0, { timeout: 20_000 });
  await expect(player.locator('img, [role="img"]').first()).toBeVisible();
  expect(hits.filter((h) => h === 'index.m3u8').length).toBeGreaterThanOrEqual(2);
});
