/**
 * Contract conformance of the web app against contracts/openapi.yaml:
 *  1. every MSW mock-gateway route (method + path) exists in the spec;
 *  2. every mock fixture response validates against the operation's response schema (ajv);
 *  3. every API call the web app makes (client.ts, server-side gateway calls) targets a spec operation;
 *  4. nothing calls the gateway outside the typed helpers.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { http, HttpResponse } from 'msw';
import { MOCK_ROUTES, MOCK_ROUTE_HEADER, MOCK_HEADERS } from './handlers';
import { hasOperation, matchSpecPath, publicOperations, specOperations, stubOperations, validateResponse } from '@/test/contract';
import { PUBLIC_MOCK_ROUTES } from './public';
import { actAs, getTestDb, server, takeContractViolations } from '@/test/msw';

const OWNER = '00000000-0000-4000-8009-000000000004';
const KAVERI_OWNER = '00000000-0000-4000-8009-000000000008';
const ADMIN = '00000000-0000-4000-8009-000000000001';
const DEALER = '00000000-0000-4000-8009-000000000009';
const TECH = '00000000-0000-4000-8009-000000000010';

describe('MSW handlers ⊆ openapi.yaml', () => {
  it('registers a non-trivial set of routes, each declared in the contract', () => {
    expect(MOCK_ROUTES.length).toBeGreaterThan(100);
    const missing = MOCK_ROUTES.filter((r) => !hasOperation(r.method, r.path)).map((r) => `${r.method.toUpperCase()} ${r.path}`);
    expect(missing).toEqual([]);
  });

  it('every contract-first (stub) operation has a mock, and area routes are tagged with their owner', () => {
    // The backend has implemented the former contract-first operations, so the stub list may be empty; any operation
    // still marked x-implementation: stub must have a mock.
    const stubs = stubOperations();
    const mocked = new Set(MOCK_ROUTES.map((r) => `${r.method} ${r.path}`));
    expect(stubs.filter((o) => !mocked.has(`${o.method} ${o.path}`)).map((o) => `${o.method.toUpperCase()} ${o.path}`)).toEqual([]);
    expect(MOCK_ROUTES.every((r) => r.area)).toBe(true);
    expect(MOCK_ROUTES.filter((r) => r.area === 'platform').length).toBeGreaterThanOrEqual(25);
  });

  it('the contract watcher flags schema violations and unmatched requests', async () => {
    server.use(http.get('*/api/v1/sites', () => {
      const res = HttpResponse.json({ items: [{ id: 42 }] });
      res.headers.set(MOCK_ROUTE_HEADER, 'get /sites');
      return res;
    }));
    await fetch('/api/v1/sites');
    await fetch('/api/v1/definitely-not-a-route');
    const v = await takeContractViolations();
    expect(v.some((x) => x.startsWith('get /sites 200: /items/0/id'))).toBe(true);
    expect(v.some((x) => x.startsWith('unmatched request: GET /api/v1/definitely-not-a-route'))).toBe(true);
  });
});

let faceJob = { id: '', job_id: '' };
let ruleTestJob = '';
/** First id of list routes whose rows are derived (not stored in the fixture DB); filled before the GET loop. */
const listed: Record<string, string> = {};
/** Fills `{param}` segments with an id from the fixture DB so every GET route can be exercised. */
function sampleParams(path: string): Record<string, string> | null {
  const db = getTestDb();
  const first = <X extends { id?: string | number | null }>(xs: X[]) => String(xs[0]?.id ?? '');
  type Row = { id?: string | null };
  const ext = <S,>(area: string) => (db.ext[area] ?? {}) as S;
  const table: Record<string, () => string> = {
    '/sites/{id}': () => first(db.sites), '/sites/{id}/health': () => first(db.sites), '/cameras/{id}': () => first(db.cameras),
    '/cameras/{id}/snapshot': () => first(db.cameras), '/zones/{id}': () => first(db.zones), '/config-versions/{id}': () => first(db.configVersions),
    '/rule-definitions/{id}': () => first(db.ruleDefinitions), '/rule-configs/{id}': () => first(db.ruleConfigs), '/alerts/{id}': () => first(db.alerts),
    '/events/{id}': () => first(db.events), '/tenants/{id}': () => first(db.tenants), '/dealers/{id}/commissions': () => first(db.dealers),
    '/technician/jobs/{id}': () => first(db.surveys), '/site-surveys/{id}': () => first(db.surveys), '/technician/jobs/{id}/connector': () => first(db.surveys),
    '/clips/{id}/url': () => first(db.clips), '/evidence-packs/{id}/verify': () => first(db.evidencePacks),
    '/evidence-packs/{id}/download': () => first(db.evidencePacks), '/alerts/{id}/snapshot-url': () => first(db.alerts.filter((a) => a.snapshot_key)),
    '/invoices/{id}/pdf': () => first(db.invoices.filter((i) => i.status !== 'draft' && i.status !== 'void')),
    '/data-requests/{id}/certificate': () => first(db.dataRequests.filter((d) => d.status === 'completed' && d.certificate_sha256)),
    '/assistant/conversations/{id}/messages': () => first(db.conversations), '/dealer-leads/{id}': () => first(db.dealerLeads),
    '/tenants/{id}/retention': () => first(db.tenants), '/cameras/{id}/recordings': () => first(db.cameras),
    // competitor-backlog (BL-xx) additions
    '/sites/{id}/escrow-config': () => first(db.sites), '/sites/{id}/checklists': () => first(db.sites), '/sites/{id}/bandwidth': () => first(db.sites),
    '/sites/{id}/patrol-config': () => first(db.sites), '/sites/{id}/placement-scores': () => first(db.sites), '/recorders/{id}/health': () => first(db.recorders),
    '/cameras/{id}/privacy-masks': () => first(db.cameras), '/vehicles-seen/{id}/photos': () => first(db.vehicles),
    '/alert-threads/{id}': () => listed['/alert-threads'] ?? '', '/billing-exceptions/{id}': () => listed['/billing-exceptions'] ?? '',
    '/shipments/{id}': () => listed['/shipments'] ?? '',
    // org area (UI v2)
    '/staff/{id}': () => first(db.staff), '/invoices/{id}': () => first(db.invoices), '/data-requests/{id}': () => first(db.dataRequests),
    '/legal-holds/{id}': () => first((db.ext.org as { legalHolds: { id?: string | null }[] }).legalHolds), '/support-tickets/{id}': () => first(db.tickets), '/audit-logs/{id}': () => first(db.audit),
    // configure area (UI v2)
    '/recorders/{id}': () => first(db.recorders), '/schedules/{id}': () => first(ext<{ schedules: Row[] }>('configure').schedules),
    '/escalation-policies/{id}': () => first(db.escalationPolicies), '/integrations/{id}': () => first(db.integrations), '/integration-runs/{id}': () => first(db.integrationRuns),
    '/sites/{id}/arm-state': () => first(db.sites),
    // monitor area (UI v2)
    '/clips/{id}': () => first(db.clips), '/evidence-packs/{id}': () => first(db.evidencePacks), '/incidents/{id}': () => first(db.incidents.filter((i) => i.tenant_id)),
    '/vehicles-seen/{id}': () => first(db.vehicles), '/reports/{id}': () => first(ext<{ reports: Row[] }>('monitor').reports),
  };
  if (path === '/rules/test/{job_id}') return { job_id: ruleTestJob };
  if (path === '/staff/{id}/face-templates/jobs/{job_id}') return faceJob;
  if (!path.includes('{')) return {};
  const f = table[path];
  return f ? { id: f() } : null;
}

const USERS_FOR: [RegExp, string][] = [
  [/^\/(admin|feature-flags|ai-provider-configs|ai-usage|incidents|incident-timeline|support-tickets|maintenance-windows|plans|dealers$|tenants)/, ADMIN],
  [/^\/dealers\/\{id\}\/commissions/, DEALER],
  [/^\/dealer-leads/, DEALER],
  [/^\/inventory/, DEALER],
  [/^\/(technician|site-surveys)/, TECH],
  [/^\/(vehicles-seen|shipments|packing|weighbridge)/, KAVERI_OWNER],
];

describe('mock fixture responses validate against the response schemas', () => {
  it('every GET route returns a schema-valid 2xx body for a permitted user', async () => {
    const checked: string[] = [];
    const failures: string[] = [];
    actAs(OWNER);
    const pack = await fetch('/api/v1/evidence-packs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Case 1', reason: 'Insurance claim', event_ids: [getTestDb().events[0]!.id] }) });
    expect(pack.status).toBe(201);
    const job = await fetch('/api/v1/rules/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rule_id: getTestDb().ruleDefinitions[0]!.id, camera_id: getTestDb().cameras[0]!.id, from: new Date(Date.now() - 600_000).toISOString(), to: new Date(Date.now() - 60_000).toISOString() }) });
    expect(job.status).toBe(202);
    ruleTestJob = ((await job.json()) as { job_id: string }).job_id;
    const db = getTestDb();
    const consented = db.staffConsents.find((c) => c.purpose === 'face_attendance' && !c.withdrawn_at && db.staff.some((st) => st.id === c.staff_id && st.tenant_id === db.tenants[0]?.id))?.staff_id ?? '';
    const fd = new FormData();
    fd.append('photos', new File(['x'], 'front.jpg', { type: 'image/jpeg' }));
    const enrol = await fetch(`/api/v1/staff/${consented}/face-templates`, { method: 'POST', body: fd });
    expect(enrol.status).toBe(202);
    faceJob = { id: consented, job_id: ((await enrol.json()) as { job_id: string }).job_id };
    for (const [path, user] of [['/alert-threads', OWNER], ['/billing-exceptions', OWNER], ['/shipments', KAVERI_OWNER]] as const) {
      actAs(user);
      const list = (await (await fetch(`/api/v1${path}`)).json()) as { items: { id: string }[] };
      listed[path] = list.items[0]?.id ?? '';
    }
    for (const r of MOCK_ROUTES.filter((x) => x.method === 'get')) {
      const params = sampleParams(r.path);
      if (!params) {
        failures.push(`no sample parameters for ${r.path}`);
        continue;
      }
      actAs(USERS_FOR.find(([re]) => re.test(r.path))?.[1] ?? OWNER);
      const extra = r.path.startsWith('/reports/')
        ? '?from=2026-11-01T00:00:00Z&to=2026-12-31T00:00:00Z'
        : r.path === '/storage/signed-url'
          ? `?bucket=clips&key=${encodeURIComponent(`${getTestDb().tenants[0]!.id}/${getTestDb().sites[0]!.id}/cam/clip.mp4`)}`
          : '';
      const url = `/api/v1${r.path.replace(/\{([^}]+)\}/g, (_, k: string) => encodeURIComponent(params[k] ?? ''))}${extra}`;
      const res = await fetch(url, { headers: { [MOCK_HEADERS.tenant]: '' } });
      // The mock has no object storage: clip URLs answer 404 clip_not_in_buffer (V10), which the contract declares.
      if (res.status >= 300 && !(r.path === '/clips/{id}/url' && res.status === 404)) {
        failures.push(`${r.path} → ${res.status} ${await res.text()}`);
        continue;
      }
      const body: unknown = res.headers.get('content-type')?.includes('json') ? await res.json() : undefined;
      failures.push(...validateResponse('get', r.path, res.status, body));
      checked.push(r.path);
    }
    failures.push(...(await takeContractViolations()));
    expect(failures).toEqual([]);
    expect(checked.length).toBeGreaterThan(60);
  });
});

// ---------------------------------------------------------------------------
// Static scan of the app's own gateway calls
// ---------------------------------------------------------------------------
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (name !== 'mocks' && name !== 'test') sourceFiles(p, out);
    } else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== 'generated.ts') out.push(p);
  }
  return out;
}
const SRC = join(process.cwd(), 'src');

/** (method, path) for every typed call: get('/x'), post('/x/{id}'), gatewayGet('/me', …), ACK_ROUTE entries. */
export function extractCalls(): { file: string; method: string; path: string }[] {
  const calls: { file: string; method: string; path: string }[] = [];
  for (const file of sourceFiles(SRC)) {
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?<![\w.])(get|post|put|patch|del|gatewayGet|gatewayPost|gatewayDelete)\(\s*'(\/[^']*)'/g)) {
      const fn = m[1]!;
      const method = fn === 'del' || fn === 'gatewayDelete' ? 'delete' : fn.startsWith('gateway') ? fn.slice('gateway'.length).toLowerCase() : fn;
      calls.push({ file: file.slice(SRC.length + 1), method, path: m[2]! });
    }
    const ack = /ACK_ROUTE = \{([\s\S]*?)\}/.exec(src);
    if (ack) for (const m of ack[1]!.matchAll(/'(\/alerts\/\{id\}\/[a-z-]+)'/g)) calls.push({ file: file.slice(SRC.length + 1), method: 'post', path: m[1]! });
  }
  return calls;
}

describe('web app API calls ⊆ openapi.yaml', () => {
  it('every client function / server-side gateway call targets a declared operation', () => {
    const calls = extractCalls();
    expect(calls.length).toBeGreaterThan(130);
    const unmatched = calls.filter((c) => !hasOperation(c.method, c.path)).map((c) => `${c.file}: ${c.method.toUpperCase()} ${c.path}`);
    expect(unmatched).toEqual([]);
  });

  it('each `api.*` function maps to a spec operation (client.ts covers every call site)', () => {
    const client = readFileSync(join(SRC, 'lib/api/client.ts'), 'utf8');
    const ops = new Set(extractCalls().filter((c) => c.file === 'lib/api/client.ts').map((c) => `${c.method} ${c.path}`));
    expect(ops.size).toBeGreaterThan(110);
    // Raw request() is only used by the typed helpers themselves.
    expect(client.match(/(?<![\w.])request(<[^>]*>)?\(/g)?.length).toBe(6); // definition + get/post/put/patch/del
  });

  it('no code outside the typed helpers calls /api/v1 directly', () => {
    const offenders = sourceFiles(SRC)
      .filter((f) => !f.endsWith('lib/api/client.ts') && !f.endsWith('lib/server/gateway.ts') && !f.endsWith('lib/server/bff.ts'))
      .flatMap((f) => {
        const src = readFileSync(f, 'utf8');
        return [...src.matchAll(/(?:fetch|request)\(\s*[`'"]([^`'"]*\/api\/v1[^`'"]*)/g)].map((m) => `${f.slice(SRC.length + 1)}: ${m[1]}`);
      });
    expect(offenders).toEqual([]);
  });

  it('mock-mode server actions only call declared operations', () => {
    const actions = readFileSync(join(SRC, 'app/actions.ts'), 'utf8');
    const used = [...actions.matchAll(/mockGatewayFetch\('([A-Z]+)', `?'?(\/[^`'$]+)/g)].map((m) => ({ method: m[1]!.toLowerCase(), path: m[2]! }));
    expect(used.length).toBe(2);
    for (const u of used) expect(matchSpecPath(u.method, u.path.replace(/\/$/, '/x')), `${u.method} ${u.path}`).not.toBeNull();
  });

  it('the contract has the v1.1 web endpoints the panel relies on', () => {
    const need = ['get /dashboard', 'get /admin/overview', 'post /recorders/test', 'post /recorders/discover', 'post /assistant/query', 'get /notification-settings', 'put /notification-settings', 'get /reports/summary', 'post /admin/dlq/replay', 'post /admin/impersonations', 'delete /admin/impersonations/{id}', 'post /push/subscriptions', 'delete /push/subscriptions', 'get /me'];
    const have = new Set(specOperations().map((o) => `${o.method} ${o.path}`));
    expect(need.filter((n) => !have.has(n))).toEqual([]);
  });
});

describe('public (no-login) mock routes ⊆ openapi.yaml', () => {
  it('serves exactly the /public/* operations of the contract, with schema-valid answers', async () => {
    const ops = publicOperations().map((o) => `${o.method} ${o.path}`).sort();
    expect(PUBLIC_MOCK_ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(ops);
    const db = getTestDb();
    const pack = db.evidencePacks.find((p) => p.status === 'sealed' && p.manifest_sha256);
    const calls: [string, string, number, unknown?][] = [
      ['GET', `/public/verify/${pack?.manifest_sha256 ?? 'a'.repeat(64)}`, 200],
      ['GET', `/public/verify/${'0'.repeat(64)}`, 200],
      ['GET', '/public/verify/not-a-hash', 422],
      ['POST', '/public/live-shares/demo-live/session', 201],
      ['POST', '/public/live-shares/demo-expired/session', 404],
      ['GET', '/public/proof/demo-proof', 200],
      ['GET', '/public/proof/nope', 404],
      ['POST', '/public/privacy-requests', 201, { code: 'LJ-TNR-01', name: 'Revathi', request_type: 'access', subject_type: 'visitor', phone: '+919840055667', details: 'Visited on 28 Nov' }],
      ['POST', '/public/privacy-requests', 404, { code: 'LJ-OLD-09', name: 'Revathi', request_type: 'access', subject_type: 'visitor' }],
      ['POST', '/public/privacy-requests', 422, { code: 'LJ-TNR-01', name: '', request_type: 'withdraw', subject_type: 'visitor' }],
    ];
    for (const [method, path, status, body] of calls) {
      const res = await fetch(`/api${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
      expect(res.status, `${method} ${path}`).toBe(status);
    }
    expect(await takeContractViolations()).toEqual([]);
  });
});

describe('mock mutation responses validate against the response schemas', () => {
  it('representative writes across every area return schema-valid bodies', async () => {
    const { api } = await import('@/lib/api/client');
    const db = getTestDb();
    const site = db.sites[0]!.id!;
    actAs(OWNER);
    const created = await api.createSite({ name: 'Anna Nagar', code: 'ANN', kind: 'shop', connection_mode: 'connector' });
    await api.updateSite(created.id!, { name: 'Anna Nagar Branch' });
    await api.updateCamera(db.cameras[0]!.id!, { analysis_enabled: false });
    await api.testRecorder({ site_id: site, vendor: 'dahua', host: '10.8.0.40', rtsp_port: 554, username: 'v', password: 'p' });
    await api.discoverRecorders({ site_id: site, cidr: '192.168.1.0/24' });
    await api.createRecorderWithCameras({ site_id: site, name: 'NVR', vendor: 'dahua', host: '10.8.0.41', rtsp_port: 554, channels: 2, username: 'v', password: 'p', cameras: [{ channel: 1, name: 'New 1', analysis_enabled: true }] });
    const rc = await api.createRuleConfig({ rule_id: 'jewellery.counter.unattended', site_id: site, thresholds: { max_minutes: 5 } as never });
    await api.updateRuleConfig(rc.id!, { enabled: false }, rc.version);
    await api.ackAlert(db.alerts[0]!.id!, 'ack');
    await api.ackAlert(db.alerts[1]!.id!, 'resolve', 'done');
    await api.assistantAsk({ text: 'Which cameras are offline?', locale: 'en' });
    await api.createStaff({ full_name: 'Kavya', site_id: site });
    await api.recordConsent({ staff_id: db.staff[2]!.id!, purpose: 'face_attendance', method: 'signed_paper', notice_version: '2026-01' });
    await api.deleteFaceTemplates(db.staff[3]!.id!);
    const integ = await api.createIntegration({ kind: 'webhook', name: 'Hook', config: { url: 'https://example.in/h' } as never });
    await api.updateIntegration(integ.id!, { status: 'paused' });
    await api.uploadIntegrationCsv(db.integrations[0]!.id!, 'a,b,c\n1,2,3\n');
    const key = await api.createApiKey({ name: 'Reports', scopes: ['report:read'] });
    await api.revokeApiKey(key.id!);
    await api.saveNotificationSettings({ scope: 'me', channels: ['whatsapp', 'push'], locale: 'ta', quiet_hours: { enabled: true, start: '22:00', end: '06:00' } });
    await api.updateEscalationPolicy(db.escalationPolicies[0]!.id!, { name: 'Default' });
    await api.subscribePush({ platform: 'expo', token: 'ExponentPushToken[x]' });
    await api.invite({ full_name: 'Ravi', phone_e164: '+919876500000', role_key: 'viewer', scope_type: 'tenant' });
    const role = await api.createRole({ key: 'gate_guard', name: 'Gate guard', permissions: ['alert:read'], allowed_scopes: ['tenant'] });
    await api.updateRole(role.id!, { permissions: ['alert:read', 'alert:ack'] });
    await api.deleteRole(role.id!);
    await api.updateSubscription(db.subscriptions[0]!.id!, { retention_days: 90 });
    await api.createDataRequest({ request_type: 'access', subject_type: 'visitor', subject_name: 'R. Kannan' });
    await api.reconnectCamera(db.cameras[0]!.id!);
    await api.setRetention(db.tenants[0]!.id!, { retention_days: 30, confirm_data_loss: true });
    await api.retryIntegrationRun(db.integrationRuns.find((r) => r.status === 'partial')!.id!);
    await api.invoicePdf(db.invoices[0]!.id!);
    await api.storageUrl('snapshots', `${db.tenants[0]!.id}/${site}/cam/2026/12/01/e.jpg`);
    const em = await api.triggerEmergency({ action: 'lockdown', scope: 'tenant', reason: 'Night lockdown', duration_minutes: 60 });
    await api.endEmergency(em.id, 'Morning opening');
    actAs(ADMIN);
    await api.updateRetentionPolicy(db.retentionPolicies[0]!.id!, { retention_days: 30 });
    await api.admin.recordPayment(db.invoices[0]!.id!, { method: 'neft', reference: 'HDFC N123', amount_paise: 100_000, paid_at: new Date().toISOString() });
    await api.admin.setTenantStatus(db.tenants[2]!.id!, { status: 'suspended', reason: 'Chargeback dispute' });
    await api.admin.testAiProvider('anthropic', { capability: 'chat' });
    await api.admin.updatePlan(db.plans[1]!.id!, { retention_days: 90 });
    await api.admin.createTenant({ name: 'Velan Transports', slug: 'velan-transports', vertical: 'logistics', owner: { full_name: 'Velan' } });
    await api.admin.createDealer({ name: 'Delta CCTV' });
    await api.admin.updatePlan(db.plans[0]!.id!, { price_paise: 109_900 });
    await api.admin.updateFlag(db.flags[0]!.id!, { rollout_percent: 50 });
    await api.admin.updateAiConfig(db.aiConfigs[0]!.id!, { chain: [{ provider: 'anthropic', model: 'claude-haiku' }] });
    const inc = await api.admin.createIncident({ kind: 'platform', title: 'Gateway latency high' });
    await api.admin.updateIncident(inc.id!, { status: 'monitoring' });
    await api.admin.addIncidentNote({ incident_id: inc.id!, kind: 'note', body: 'Scaled out' });
    await api.admin.updateTicket(db.tickets[0]!.id!, { status: 'resolved' });
    await api.admin.replayDlq({ origin_prefix: 'wm.alert.raise', dry_run: true });
    const mw = await api.admin.createMaintenance({ tenant_id: db.tenants[0]!.id!, starts_at: new Date(Date.now() + 3_600_000).toISOString(), ends_at: new Date(Date.now() + 7_200_000).toISOString(), reason: 'Firmware update' });
    await api.admin.updateMaintenance(mw.id!, { reason: 'Firmware update v2' });
    actAs(DEALER);
    await api.dealer.onboard({ name: 'Thangam Jewels', slug: 'thangam-jewels', vertical: 'jewellery' });
    const lead = await api.dealer.createLead({ business_name: 'Kovai Gold', phone_e164: '+919876511111', vertical: 'jewellery', source: 'walk_in' });
    await api.dealer.updateLead(lead.id!, { status: 'lost', lost_reason: 'Chose a competitor' });
    await api.dealer.deleteLead(lead.id!);
    actAs(TECH);
    await api.tech.updateSurvey(db.surveys[0]!.id!, { upload_mbps: 8.5, notes: 'ok' });
    await api.tech.speedTestUpload('x'.repeat(1024));
    expect(await takeContractViolations()).toEqual([]);
  });
});
