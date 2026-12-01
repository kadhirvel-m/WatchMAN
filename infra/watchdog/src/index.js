// WatchMAN external watchdog - Cloudflare Worker (runs outside the office; P01).
//   scheduled (every minute): probe https://health.<domain>/healthz through the tunnel using a
//     Cloudflare Access service token; combine with the Alertmanager dead-man's-switch heartbeat;
//     page founder/on-call by WhatsApp (template) with SMS fallback; notify customer contacts
//     after 10 min; send "back online" on recovery.
//   POST /heartbeat/alertmanager  (Bearer HEARTBEAT_TOKEN) - Alertmanager Watchdog webhook.
//   GET  /status                  - non-PII JSON status for the ops dashboard.
import { evaluate, initialState, maskPhone, parsePhones, safeEqual } from './logic.js';

const STATE_KEY = 'state:v1';
const PROBE_TIMEOUT_MS = 10_000;
const SEND_TIMEOUT_MS = 8_000;

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runCheck(env));
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/heartbeat/alertmanager') {
      const auth = request.headers.get('authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!env.HEARTBEAT_TOKEN || !safeEqual(token, env.HEARTBEAT_TOKEN)) {
        return json({ error: 'unauthorized' }, 401);
      }
      const state = await loadState(env);
      state.lastHeartbeat = Math.floor(Date.now() / 1000);
      await env.WATCHDOG_KV.put(STATE_KEY, JSON.stringify(state));
      return json({ ok: true });
    }
    if (request.method === 'GET' && url.pathname === '/status') {
      const s = await loadState(env);
      return json({ status: s.status, down_since: s.downSince, last_heartbeat: s.lastHeartbeat, last_probe_ok: s.lastProbeOk });
    }
    return json({ error: 'not found' }, 404);
  },
};

async function runCheck(env) {
  const now = Math.floor(Date.now() / 1000);
  const probe = await probeOffice(env);
  const prev = await loadState(env);
  const { state, actions } = evaluate(prev, probe, now);
  await env.WATCHDOG_KV.put(STATE_KEY, JSON.stringify(state));
  log('info', 'probe', { ok: probe.ok, status: probe.httpStatus, latency_ms: probe.latencyMs, office: state.status });
  for (const a of actions) {
    const phones = a.audience === 'founder' ? parsePhones(env.FOUNDER_PHONES) : await customerPhones(env);
    const text = message(a, env);
    for (const phone of phones) {
      const delivered = await sendWhatsApp(env, phone, a, text);
      if (!delivered) await sendSms(env, phone, text);
    }
  }
}

async function probeOffice(env) {
  const started = Date.now();
  try {
    const res = await fetch(env.HEALTH_URL, {
      headers: { 'CF-Access-Client-Id': env.CF_ACCESS_CLIENT_ID || '', 'CF-Access-Client-Secret': env.CF_ACCESS_CLIENT_SECRET || '' },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      cf: { cacheTtl: 0 },
    });
    return { ok: res.status === 200, httpStatus: res.status, latencyMs: Date.now() - started, error: null };
  } catch (e) {
    return { ok: false, httpStatus: null, latencyMs: Date.now() - started, error: e?.name === 'TimeoutError' ? 'timeout' : 'network error' };
  }
}

async function loadState(env) {
  const raw = await env.WATCHDOG_KV.get(STATE_KEY);
  if (!raw) return initialState();
  try {
    return { ...initialState(), ...JSON.parse(raw) };
  } catch {
    return initialState();
  }
}

async function customerPhones(env) {
  // Maintained by ops (wrangler kv key put contacts:customers "+91...,+91...") - owner/manager
  // numbers of tenants that opted in to platform status notices.
  return parsePhones(await env.WATCHDOG_KV.get('contacts:customers'));
}

function message(a, env) {
  const brand = env.BRAND_NAME || 'WatchMAN';
  if (a.audience === 'founder') {
    return a.type === 'recovered' ? `[${brand} watchdog] RECOVERED: ${a.reason}` : `[${brand} watchdog] OFFICE DOWN: ${a.reason}. Runbook: office-down`;
  }
  return a.type === 'recovered'
    ? `${brand}: monitoring is back online. அலர்ட் சேவை மீண்டும் இயங்குகிறது.`
    : `${brand}: our monitoring centre is temporarily unreachable; alerts may be delayed. Please keep your DVR recording. எங்கள் கண்காணிப்பு மையம் தற்காலிகமாக இணைப்பில் இல்லை.`;
}

async function sendWhatsApp(env, phone, action, text) {
  if (!env.WA_TOKEN || !env.WA_PHONE_NUMBER_ID) return false;
  // Business-initiated messages need an approved template; the body parameter carries `text`.
  const template = action.audience === 'founder' ? env.WA_TEMPLATE_OPS || 'watchman_ops_alert' : env.WA_TEMPLATE_STATUS || 'watchman_service_status';
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${env.WA_PHONE_NUMBER_ID}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.WA_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phone.replace('+', ''),
        type: 'template',
        template: { name: template, language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: text.slice(0, 1000) }] }] },
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    log(res.ok ? 'info' : 'warn', 'whatsapp', { to: maskPhone(phone), status: res.status, audience: action.audience });
    return res.ok;
  } catch (e) {
    log('warn', 'whatsapp failed', { to: maskPhone(phone), error: e?.name || 'error' });
    return false;
  }
}

async function sendSms(env, phone, text) {
  // Generic HTTP SMS gateway (e.g. an Indian DLT-registered provider). Body format is configurable
  // so the provider can change without code changes: SMS_URL receives JSON {to, text, sender}.
  if (!env.SMS_URL || !env.SMS_TOKEN) return false;
  try {
    const res = await fetch(env.SMS_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.SMS_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ to: phone, text: text.slice(0, 300), sender: env.SMS_SENDER || 'WTCHMN' }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    log(res.ok ? 'info' : 'error', 'sms', { to: maskPhone(phone), status: res.status });
    return res.ok;
  } catch (e) {
    log('error', 'sms failed', { to: maskPhone(phone), error: e?.name || 'error' });
    return false;
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

function log(level, msg, fields = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, service: 'watchdog', msg, ...fields }));
}
