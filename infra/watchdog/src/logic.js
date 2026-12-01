// Pure decision logic for the WatchMAN external watchdog (failure mode P01).
// No I/O here so it is fully unit-testable with `node --test`.

export const DEFAULTS = Object.freeze({
  probeFailuresToDeclareDown: 3, // 3 consecutive 1-min probes
  heartbeatStaleSeconds: 180, // Alertmanager dead-man's switch silent for 3 min
  customerNoticeAfterSeconds: 600, // tell customers only after 10 min of confirmed outage
  repeatFounderEverySeconds: 1800, // re-page every 30 min while down
});

/**
 * @typedef {{status:'up'|'down', consecutiveFailures:number, downSince:number|null,
 *            lastHeartbeat:number|null, lastFounderPage:number|null, customersNotified:boolean,
 *            lastProbeOk:number|null}} State
 * @typedef {{ok:boolean, httpStatus:number|null, latencyMs:number|null, error:string|null}} Probe
 */

/** @returns {State} */
export function initialState() {
  return {
    status: 'up',
    consecutiveFailures: 0,
    downSince: null,
    lastHeartbeat: null,
    lastFounderPage: null,
    customersNotified: false,
    lastProbeOk: null,
  };
}

/**
 * Decide the next state and side effects.
 * Office is DOWN when probes fail N times in a row AND the Alertmanager heartbeat is stale
 * (or never seen). Requiring both avoids paging on a single path blip: the heartbeat travels
 * office -> internet -> worker, the probe travels worker -> Cloudflare -> tunnel -> office.
 * @param {State} prev @param {Probe} probe @param {number} now unix seconds
 * @returns {{state: State, actions: Array<{type:string, audience:'founder'|'customers', reason:string}>}}
 */
export function evaluate(prev, probe, now, cfg = DEFAULTS) {
  const s = { ...prev };
  const actions = [];
  if (probe.ok) {
    s.consecutiveFailures = 0;
    s.lastProbeOk = now;
  } else {
    s.consecutiveFailures += 1;
  }
  const heartbeatStale = s.lastHeartbeat === null || now - s.lastHeartbeat > cfg.heartbeatStaleSeconds;
  const probesDown = s.consecutiveFailures >= cfg.probeFailuresToDeclareDown;

  if (s.status === 'up' && probesDown && heartbeatStale) {
    s.status = 'down';
    s.downSince = now;
    s.lastFounderPage = now;
    s.customersNotified = false;
    actions.push({ type: 'page', audience: 'founder', reason: describe(probe, s, now) });
  } else if (s.status === 'down') {
    const recovered = probe.ok || !heartbeatStale;
    if (recovered) {
      const minutes = Math.max(1, Math.round((now - (s.downSince ?? now)) / 60));
      actions.push({ type: 'recovered', audience: 'founder', reason: `office reachable again after ${minutes} min` });
      if (s.customersNotified) {
        actions.push({ type: 'recovered', audience: 'customers', reason: `service restored after ${minutes} min` });
      }
      s.status = 'up';
      s.downSince = null;
      s.customersNotified = false;
      s.lastFounderPage = null;
    } else {
      if (!s.customersNotified && now - s.downSince >= cfg.customerNoticeAfterSeconds) {
        s.customersNotified = true;
        actions.push({ type: 'outage-notice', audience: 'customers', reason: 'monitoring centre unreachable' });
      }
      if (s.lastFounderPage !== null && now - s.lastFounderPage >= cfg.repeatFounderEverySeconds) {
        s.lastFounderPage = now;
        actions.push({ type: 'page', audience: 'founder', reason: `still down for ${Math.round((now - s.downSince) / 60)} min` });
      }
    }
  }
  return { state: s, actions };
}

function describe(probe, s, now) {
  const hb = s.lastHeartbeat === null ? 'never' : `${now - s.lastHeartbeat}s ago`;
  const why = probe.error ? probe.error : `HTTP ${probe.httpStatus}`;
  return `office health probe failed ${s.consecutiveFailures}x (${why}); Alertmanager heartbeat ${hb}`;
}

/** Mask a phone number to its last 4 digits for logs (contracts §0). */
export function maskPhone(p) {
  const digits = String(p).replace(/\D/g, '');
  return digits.length <= 4 ? '****' : `${'*'.repeat(digits.length - 4)}${digits.slice(-4)}`;
}

/** Parse a comma-separated E.164 list, dropping anything invalid. */
export function parsePhones(csv) {
  return String(csv || '')
    .split(',')
    .map((x) => x.trim())
    .filter((x) => /^\+[1-9]\d{7,14}$/.test(x));
}

/** Constant-time string compare for the heartbeat bearer token. */
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i += 1) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
