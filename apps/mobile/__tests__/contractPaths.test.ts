/**
 * Every gateway call the mobile client makes is an operation of contracts/openapi.yaml (path + method),
 * and JSON request bodies only use properties the contract declares, with its enum values.
 * Calls are captured at the fetch layer by invoking each createApi() function with placeholder arguments.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ApiClient, type FetchLike } from '@/api/client';
import { createApi, signaturePath } from '@/api/endpoints';

// js-yaml ships no types (transitive dev dependency of the Expo toolchain).
// eslint-disable-next-line @typescript-eslint/no-require-imports
const yaml = require('js-yaml') as { load: (s: string) => unknown };

type Schema = { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; enum?: unknown[]; $ref?: string; items?: Schema; oneOf?: Schema[] };
type Op = { requestBody?: { content?: Record<string, { schema?: Schema }> } };
const spec = yaml.load(readFileSync(join(__dirname, '..', '..', '..', 'contracts', 'openapi.yaml'), 'utf8')) as {
  paths: Record<string, Record<string, Op>>;
  components: { schemas: Record<string, Schema> };
};
const deref = (s: Schema | undefined): Schema | undefined => (s?.$ref ? deref(spec.components.schemas[s.$ref.split('/').pop()!]) : s);
const templates = Object.keys(spec.paths).map((p) => ({ p, re: new RegExp(`^${p.replace(/\{[^}]+\}/g, '[^/]+')}$`) }));
const opFor = (method: string, path: string) => {
  const t = templates.filter((x) => x.re.test(path)).sort((a, b) => (a.p.match(/\{/g)?.length ?? 0) - (b.p.match(/\{/g)?.length ?? 0))[0];
  return t ? { template: t.p, op: spec.paths[t.p]![method.toLowerCase()] } : null;
};

type Call = { method: string; path: string; body: unknown };
function capture() {
  const calls: Call[] = [];
  const f: FetchLike = async (input, init) => {
    const u = new URL(input);
    calls.push({ method: (init.method ?? 'GET').toUpperCase(), path: u.pathname, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
    // completeJob reads the survey before patching it
    if (/\/site-surveys\/[^/]+$/.test(u.pathname) && (init.method ?? 'GET') === 'GET') return new Response(JSON.stringify({ id: 'job-1', checklist: { kind: 'install' } }), { status: 200 });
    return new Response('{}', { status: 422 });
  };
  const api = createApi(new ApiClient({ baseUrl: 'https://api.watchman.test', hostAllowlist: ['api.watchman.test'], fetchImpl: f, getAccessToken: async () => 't', maxRetries: 0, sleepImpl: async () => undefined }));
  return { api, calls };
}

/** Realistic arguments for calls whose body is checked against the contract. */
const ARGS: Record<string, unknown[]> = {
  setArmState: ['site-1', { action: 'arm', reason: 'stock count' }],
  registerPushToken: [{ token: 'ExponentPushToken[x]', provider: 'expo', platform: 'android', device_id: 'd', locale: 'ta', app_version: '1.0.0' }],
  playback: ['c1', { from: '2026-12-01T10:00:00Z', to: '2026-12-01T10:05:00Z' }],
  appearanceSearch: [{ kind: 'person', attributes: { upper: 'red' } }],
  completeJob: ['job-1', { parts: [{ sku: 'HDD-2TB-SV', qty: 1 }], signature_svg: '<svg><path d="M0.0 0.0 L320.0 160.0" /></svg>', signed_by: 'Ravi', checklist: { cables: true } }, 'k'],
  ackAlert: ['a1', { action: 'false_alarm', note: 'staff' }],
  triggerPanic: ['site-1'],
  createSnooze: [{ scope: 'camera', camera_id: 'c1', minutes: 30 }],
  createLiveShare: [{ camera_ids: ['c1'], expires_minutes: 60, label: 'Police' }],
  requestClip: [{ camera_id: 'c1', from: '2026-12-01T10:00:00Z', to: '2026-12-01T10:01:00Z' }],
};

describe('mobile client ↔ contracts/openapi.yaml', () => {
  const { api, calls } = capture();
  beforeAll(async () => {
    jest.setTimeout(20_000);
    for (const [name, fn] of Object.entries(api)) {
      if (typeof fn !== 'function') continue;
      const args = ARGS[name] ?? ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', {}];
      try {
        await (fn as (...a: unknown[]) => Promise<unknown>)(...args);
      } catch {
        /* the capture fetch answers 422 */
      }
    }
  });

  it('captures the calls', () => {
    expect(calls.length).toBeGreaterThan(60);
    const patch = calls.find((c) => c.method === 'PATCH' && c.path.endsWith('/site-surveys/job-1'));
    expect(patch?.body).toMatchObject({ status: 'submitted', checklist: { kind: 'install', parts: [{ id: 'HDD-2TB-SV', qty: 1 }], signature: { name: 'Ravi', path: 'M0.0 0.0 L300.0 120.0' } } });
    expect(calls.find((c) => c.method === 'PUT' && c.path.endsWith('/arm-state'))?.body).toEqual({ source: 'mobile', action: 'arm', reason: 'stock count' });
  });

  it('only calls operations that exist in the contract', () => {
    const missing = [...new Set(calls.filter((c) => !opFor(c.method, c.path)?.op).map((c) => `${c.method} ${c.path.replace(/[0-9a-f-]{36}/g, '{id}')}`))];
    expect(missing).toEqual([]);
  });

  it('sends JSON bodies that the contract accepts (known properties, required present, enum values)', () => {
    const problems: string[] = [];
    for (const c of calls) {
      if (!c.body || typeof c.body !== 'object' || Array.isArray(c.body)) continue;
      const found = opFor(c.method, c.path);
      const schema = deref(found?.op?.requestBody?.content?.['application/json']?.schema);
      if (!schema?.properties) continue;
      const body = c.body as Record<string, unknown>;
      for (const k of Object.keys(body)) {
        const prop = deref(schema.properties[k]);
        if (!prop) problems.push(`${c.method} ${found!.template}: unknown property ${k}`);
        else if (prop.enum && !prop.enum.includes(body[k])) problems.push(`${c.method} ${found!.template}: ${k}=${String(body[k])} not in ${prop.enum.join('|')}`);
      }
      for (const r of schema.required ?? []) if (!(r in body)) problems.push(`${c.method} ${found!.template}: missing required ${r}`);
    }
    expect([...new Set(problems)]).toEqual([]);
  });
});

describe('signaturePath', () => {
  it('rescales pad strokes into the web signature viewBox as one path', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 160"><path d="M0.0 0.0 L320.0 160.0" fill="none"/><path d="M32.0 16.0 L64.0 32.0" fill="none"/></svg>';
    expect(signaturePath(svg)).toBe('M0.0 0.0 L300.0 120.0 M30.0 12.0 L60.0 24.0');
  });
});
