import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, initialState, maskPhone, parsePhones, safeEqual, DEFAULTS } from '../src/logic.js';

const ok = { ok: true, httpStatus: 200, latencyMs: 50, error: null };
const bad = { ok: false, httpStatus: null, latencyMs: 10000, error: 'timeout' };

function run(state, probes, start = 1_000_000) {
  let s = state;
  const all = [];
  probes.forEach((p, i) => {
    const r = evaluate(s, p, start + i * 60);
    s = r.state;
    all.push(...r.actions.map((a) => ({ ...a, t: i })));
  });
  return { s, all };
}

test('P01 office down pages founder after 3 failed probes with stale heartbeat', () => {
  const { s, all } = run(initialState(), [bad, bad, bad]);
  assert.equal(s.status, 'down');
  assert.equal(all.length, 1);
  assert.equal(all[0].audience, 'founder');
  assert.equal(all[0].type, 'page');
  assert.equal(all[0].t, 2);
});

test('P01 single probe blip does not page', () => {
  const { s, all } = run(initialState(), [bad, bad, ok, bad, bad, ok]);
  assert.equal(s.status, 'up');
  assert.equal(all.length, 0);
});

test('P01 fresh Alertmanager heartbeat suppresses page (probe path issue only)', () => {
  const st = { ...initialState(), lastHeartbeat: 1_000_000 + 150 };
  const { s, all } = run(st, [bad, bad, bad]);
  assert.equal(s.status, 'up');
  assert.equal(all.length, 0);
});

test('P01 customers notified once after 10 minutes, then recovery to both', () => {
  const probes = Array(14).fill(bad).concat([ok]);
  const { s, all } = run(initialState(), probes);
  const cust = all.filter((a) => a.audience === 'customers');
  assert.equal(cust.length, 2);
  assert.equal(cust[0].type, 'outage-notice');
  assert.equal(cust[0].t, 2 + DEFAULTS.customerNoticeAfterSeconds / 60);
  assert.equal(cust[1].type, 'recovered');
  assert.equal(s.status, 'up');
  assert.equal(s.customersNotified, false);
});

test('P01 short outage recovers without telling customers', () => {
  const { all } = run(initialState(), [bad, bad, bad, bad, ok]);
  assert.deepEqual(all.map((a) => `${a.audience}:${a.type}`), ['founder:page', 'founder:recovered']);
});

test('P01 founder re-paged every 30 minutes while down', () => {
  const { all } = run(initialState(), Array(2 + 61).fill(bad));
  const pages = all.filter((a) => a.audience === 'founder' && a.type === 'page');
  assert.equal(pages.length, 3);
});

test('maskPhone keeps last 4 digits only', () => {
  assert.equal(maskPhone('+919876543210'), '********3210');
  assert.equal(maskPhone('12'), '****');
});

test('parsePhones drops invalid entries', () => {
  assert.deepEqual(parsePhones('+919876543210, 98765, +14155550100,abc'), ['+919876543210', '+14155550100']);
});

test('safeEqual', () => {
  assert.equal(safeEqual('abc', 'abc'), true);
  assert.equal(safeEqual('abc', 'abd'), false);
  assert.equal(safeEqual('abc', 'ab'), false);
  assert.equal(safeEqual(undefined, 'ab'), false);
});
